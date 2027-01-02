//! 跨平台系统休眠 / 合盖唤醒事件监听（阶段 I1：把合盖/睡眠包装成“分开后再见面”）。
//!
//! - macOS：通过内置 `IOKit` 框架 `IORegisterForSystemPower` 在独立 CFRunLoop 线程监听
//!   `kIOMessageSystemWillSleep` 与 `kIOMessageSystemHasPoweredOn`（收到将休眠通知后立即
//!   调用 `IOAllowPowerChange` 放行，绝不拖慢系统合盖睡眠）；
//! - Windows：通过隐藏 message-only 窗口监听 `WM_POWERBROADCAST`（`PBT_APMSUSPEND` /
//!   `PBT_APMRESUMEAUTOMATIC` / `PBT_APMRESUMESUSPEND`）；
//! - 统一向前端广播 `mochi:system-lifecycle` 事件（`kind: "sleep" | "wake"` + `tsMs`）。

use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const SYSTEM_LIFECYCLE_EVENT: &str = "mochi:system-lifecycle";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemLifecyclePayload {
    pub kind: String,
    pub ts_ms: i64,
}

/// 跨平台主屏息屏状态采样（阶段 I2：辅助重置连续屏幕工作时长）。
#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenStatusSample {
    /// 主显示器是否已息屏/睡眠
    pub screen_asleep: Option<bool>,
}

#[tauri::command]
pub fn sample_screen_status(window: tauri::Window) -> ScreenStatusSample {
    if window.label() != "character" {
        return ScreenStatusSample::default();
    }
    read_screen_status()
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn emit_lifecycle(app: &AppHandle, kind: &str) {
    let payload = SystemLifecyclePayload {
        kind: kind.to_string(),
        ts_ms: now_epoch_ms(),
    };
    let _ = app.emit(SYSTEM_LIFECYCLE_EVENT, &payload);
}

#[cfg(target_os = "macos")]
pub fn start_monitor(app: AppHandle) {
    use std::ffi::c_void;

    type IoConnect = u32;
    type IoService = u32;
    type IoObject = u32;
    type IoNotificationPortRef = *mut c_void;
    type CfRunLoopRef = *mut c_void;
    type CfRunLoopSourceRef = *mut c_void;
    type CfStringRef = *const c_void;

    // macOS IOKit 电源状态消息常量（IOMessage.h）
    const K_IO_MESSAGE_CAN_SYSTEM_SLEEP: u32 = 0xe000_0270;
    const K_IO_MESSAGE_SYSTEM_WILL_SLEEP: u32 = 0xe000_0280;
    const K_IO_MESSAGE_SYSTEM_HAS_POWERED_ON: u32 = 0xe000_0300;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IORegisterForSystemPower(
            refcon: *mut c_void,
            the_port_ref: *mut IoNotificationPortRef,
            callback: extern "C" fn(*mut c_void, IoService, u32, *mut c_void),
            notifier: *mut IoObject,
        ) -> IoConnect;
        fn IONotificationPortGetRunLoopSource(notify: IoNotificationPortRef) -> CfRunLoopSourceRef;
        fn IOAllowPowerChange(kernel_port: IoConnect, notification_id: isize) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRunLoopGetCurrent() -> CfRunLoopRef;
        fn CFRunLoopAddSource(rl: CfRunLoopRef, source: CfRunLoopSourceRef, mode: CfStringRef);
        fn CFRunLoopRun();
        static kCFRunLoopDefaultMode: CfStringRef;
    }

    struct CallbackContext {
        app: AppHandle,
        root_port: IoConnect,
    }

    extern "C" fn power_callback(
        refcon: *mut c_void,
        _service: IoService,
        message_type: u32,
        message_argument: *mut c_void,
    ) {
        if refcon.is_null() {
            return;
        }
        // Safety: `refcon` 由 Box::into_raw 分配并常驻至进程退出
        let ctx = unsafe { &*(refcon as *const CallbackContext) };
        match message_type {
            K_IO_MESSAGE_CAN_SYSTEM_SLEEP => {
                unsafe { IOAllowPowerChange(ctx.root_port, message_argument as isize) };
            }
            K_IO_MESSAGE_SYSTEM_WILL_SLEEP => {
                // 必须先立即放行，绝不阻塞 macOS 合盖休眠，再异步广播事件
                unsafe { IOAllowPowerChange(ctx.root_port, message_argument as isize) };
                emit_lifecycle(&ctx.app, "sleep");
            }
            K_IO_MESSAGE_SYSTEM_HAS_POWERED_ON => {
                emit_lifecycle(&ctx.app, "wake");
            }
            _ => {}
        }
    }

    let _ = std::thread::Builder::new()
        .name("mochi-power-monitor".to_string())
        .spawn(move || {
            let ctx = Box::new(CallbackContext { app, root_port: 0 });
            let ctx_ptr = Box::into_raw(ctx);
            let mut notify_port: IoNotificationPortRef = std::ptr::null_mut();
            let mut notifier: IoObject = 0;

            let root_port = unsafe {
                IORegisterForSystemPower(
                    ctx_ptr.cast(),
                    &mut notify_port,
                    power_callback,
                    &mut notifier,
                )
            };
            if root_port == 0 || notify_port.is_null() {
                // 注册失败时回收上下文，前端仍由墙钟跃迁兜底
                unsafe {
                    drop(Box::from_raw(ctx_ptr));
                }
                return;
            }
            unsafe {
                (*ctx_ptr).root_port = root_port;
                let source = IONotificationPortGetRunLoopSource(notify_port);
                if source.is_null() {
                    return;
                }
                let run_loop = CFRunLoopGetCurrent();
                CFRunLoopAddSource(run_loop, source, kCFRunLoopDefaultMode);
                CFRunLoopRun();
            }
        });
}

#[cfg(target_os = "windows")]
pub fn start_monitor(app: AppHandle) {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    const WM_POWERBROADCAST: u32 = 0x0218;
    const PBT_APMSUSPEND: usize = 0x0004;
    const PBT_APMRESUMESUSPEND: usize = 0x0007;
    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
    const HWND_MESSAGE: isize = -3;

    type Hwnd = *mut c_void;
    type Hinstance = *mut c_void;

    #[repr(C)]
    struct WndClassW {
        style: u32,
        lpfn_wnd_proc: extern "system" fn(Hwnd, u32, usize, isize) -> isize,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: Hinstance,
        h_icon: *mut c_void,
        h_cursor: *mut c_void,
        hbr_background: *mut c_void,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
    }

    #[repr(C)]
    struct Msg {
        hwnd: Hwnd,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt_x: i32,
        pt_y: i32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(module_name: *const u16) -> Hinstance;
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassW(wnd_class: *const WndClassW) -> u16;
        fn CreateWindowExW(
            ex_style: u32,
            class_name: *const u16,
            window_name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: Hwnd,
            menu: *mut c_void,
            instance: Hinstance,
            param: *mut c_void,
        ) -> Hwnd;
        fn GetMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn DefWindowProcW(hwnd: Hwnd, msg: u32, w_param: usize, l_param: isize) -> isize;
    }

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    let _ = APP_HANDLE.set(app);

    extern "system" fn wnd_proc(hwnd: Hwnd, msg: u32, w_param: usize, l_param: isize) -> isize {
        if msg == WM_POWERBROADCAST {
            if let Some(app) = APP_HANDLE.get() {
                match w_param {
                    PBT_APMSUSPEND => emit_lifecycle(app, "sleep"),
                    PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => emit_lifecycle(app, "wake"),
                    _ => {}
                }
            }
            return 1;
        }
        unsafe { DefWindowProcW(hwnd, msg, w_param, l_param) }
    }

    let _ = std::thread::Builder::new()
        .name("mochi-power-monitor".to_string())
        .spawn(move || {
            let class_name: Vec<u16> = "MochiPowerMonitor\0".encode_utf16().collect();
            let h_instance = unsafe { GetModuleHandleW(std::ptr::null()) };
            let wc = WndClassW {
                style: 0,
                lpfn_wnd_proc: wnd_proc,
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance,
                h_icon: std::ptr::null_mut(),
                h_cursor: std::ptr::null_mut(),
                hbr_background: std::ptr::null_mut(),
                lpsz_menu_name: std::ptr::null(),
                lpsz_class_name: class_name.as_ptr(),
            };
            unsafe {
                RegisterClassW(&wc);
                let hwnd = CreateWindowExW(
                    0,
                    class_name.as_ptr(),
                    class_name.as_ptr(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE as Hwnd,
                    std::ptr::null_mut(),
                    h_instance,
                    std::ptr::null_mut(),
                );
                if hwnd.is_null() {
                    return;
                }
                let mut msg = std::mem::zeroed::<Msg>();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn start_monitor(_app: AppHandle) {}

#[cfg(target_os = "macos")]
fn read_screen_status() -> ScreenStatusSample {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGDisplayIsAsleep(display: u32) -> u32;
    }

    ScreenStatusSample {
        screen_asleep: Some(unsafe { CGDisplayIsAsleep(CGMainDisplayID()) } != 0),
    }
}

#[cfg(not(target_os = "macos"))]
fn read_screen_status() -> ScreenStatusSample {
    ScreenStatusSample::default()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn macos_screen_status_reads_safely() {
        let sample = read_screen_status();
        assert!(sample.screen_asleep.is_some());
    }
}
