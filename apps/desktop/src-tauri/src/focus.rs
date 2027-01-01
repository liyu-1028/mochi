use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[derive(Deserialize, Default)]
pub struct Permissions {
    fullscreen: bool,
    typing: bool,
    meeting: bool,
}

#[derive(Default, Serialize)]
pub struct Sample {
    fullscreen: Option<bool>,
    typing: Option<bool>,
    meeting: Option<bool>,
    protected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformPerceptionCaps {
    pub platform: String,
    pub window_category: bool,
    pub input_rate: bool,
    pub audio_playback: bool,
    pub cursor_motion: bool,
    pub system_idle: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PerceptionQuery {
    pub window_category: bool,
    pub input_rate: bool,
    pub audio_playback: bool,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PerceptionSample {
    pub window_category: Option<String>,
    pub input_rate_apm: Option<f64>,
    pub audio_playing: Option<bool>,
    pub protected: bool,
}

#[derive(Default)]
pub struct Sampler(Mutex<Counter>);

#[derive(Default)]
struct Counter {
    #[cfg(target_os = "macos")]
    previous: Option<(std::time::Instant, u32)>,
    #[cfg(target_os = "macos")]
    previous_apm: Option<(std::time::Instant, u32)>,
    #[cfg(target_os = "windows")]
    previous_win_tick: Option<(std::time::Instant, u32)>,
}

impl Counter {
    /// 仅清空 `sample_focus` 的打字检测基线，不破坏 `sample_perception` 的 APM 基线。
    fn clear_focus_typing(&mut self) {
        #[cfg(target_os = "macos")]
        {
            self.previous = None;
        }
    }
}

#[cfg(target_os = "macos")]
impl Counter {
    fn update(&mut self, now: std::time::Instant, count: u32) -> Option<bool> {
        let (last, before) = self.previous.replace((now, count))?;
        let elapsed = now.saturating_duration_since(last).as_millis();
        let change = count.checked_sub(before)?;
        if !(250..=1500).contains(&elapsed) {
            return None;
        }
        Some(change >= 2 && u128::from(change) * 1000 >= 4 * elapsed)
    }

    fn update_apm(&mut self, now: std::time::Instant, count: u32) -> Option<f64> {
        let (last, before) = self.previous_apm.replace((now, count))?;
        let elapsed_secs = now.saturating_duration_since(last).as_secs_f64();
        let change = count.checked_sub(before)?;
        if !(0.25..=10.0).contains(&elapsed_secs) {
            return None;
        }
        Some((f64::from(change) / elapsed_secs) * 60.0)
    }
}

/// 将应用标识符归类为粗粒度隐私安全类别，绝不输出窗口标题或原始包名。
pub fn categorize_app_identifier(raw: &str) -> &'static str {
    let id = raw.to_ascii_lowercase();
    if id.contains("zoom")
        || id.contains("teams")
        || id.contains("facetime")
        || id.contains("webex")
        || id.contains("meeting")
    {
        return "meeting";
    }
    if id.contains("vscode")
        || id.contains("cursor")
        || id.contains("jetbrains")
        || id.contains("xcode")
        || id.contains("terminal")
        || id.contains("iterm")
        || id.contains("warp")
        || id.contains("zed")
    {
        return "ide";
    }
    if id.contains("chrome")
        || id.contains("safari")
        || id.contains("firefox")
        || id.contains("edge")
        || id.contains("arc")
        || id.contains("brave")
    {
        return "browser";
    }
    if id.contains("spotify")
        || id.contains("music")
        || id.contains("vlc")
        || id.contains("iina")
        || id.contains("quicktime")
        || id.contains("bilibili")
    {
        return "media";
    }
    if id.contains("wechat")
        || id.contains("weixin")
        || id.contains("slack")
        || id.contains("discord")
        || id.contains("telegram")
        || id.contains("lark")
        || id.contains("feishu")
        || id.contains("dingtalk")
    {
        return "chat";
    }
    "other"
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{Counter, Permissions, Sample};
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSApplicationPresentationOptions, NSWorkspace};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceCounterForEventType(state: i32, event_type: u32) -> u32;
    }
    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn IsSecureEventInputEnabled() -> u8;
    }
    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyData(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const std::ffi::c_void,
            io_data_size: *mut u32,
            out_data: *mut std::ffi::c_void,
        ) -> i32;
    }

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    /// 查询 macOS 默认音频输出设备是否正在被任意进程使用（不采集声音内容、不读应用名、不申请麦克风权限）。
    pub(super) fn default_output_audio_running() -> Option<bool> {
        const SYSTEM_OBJECT: u32 = 1;
        const PROP_DEFAULT_OUTPUT_DEVICE: u32 = u32::from_be_bytes(*b"dOut");
        const PROP_DEVICE_IS_RUNNING_SOMEWHERE: u32 = u32::from_be_bytes(*b"gone");
        const SCOPE_GLOBAL: u32 = u32::from_be_bytes(*b"glob");
        const ELEMENT_MAIN: u32 = 0;

        let addr_dev = AudioObjectPropertyAddress {
            selector: PROP_DEFAULT_OUTPUT_DEVICE,
            scope: SCOPE_GLOBAL,
            element: ELEMENT_MAIN,
        };
        let mut device_id: u32 = 0;
        let mut dev_size = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                SYSTEM_OBJECT,
                &addr_dev,
                0,
                std::ptr::null(),
                &mut dev_size,
                (&mut device_id as *mut u32).cast(),
            )
        };
        if status != 0 || device_id == 0 {
            return None;
        }

        let addr_run = AudioObjectPropertyAddress {
            selector: PROP_DEVICE_IS_RUNNING_SOMEWHERE,
            scope: SCOPE_GLOBAL,
            element: ELEMENT_MAIN,
        };
        let mut running: u32 = 0;
        let mut run_size = std::mem::size_of::<u32>() as u32;
        let run_status = unsafe {
            AudioObjectGetPropertyData(
                device_id,
                &addr_run,
                0,
                std::ptr::null(),
                &mut run_size,
                (&mut running as *mut u32).cast(),
            )
        };
        if run_status != 0 {
            return None;
        }
        Some(running != 0)
    }

    pub(super) fn protected(bundle: &str) -> bool {
        [
            "com.apple.keychainaccess",
            "com.apple.passwords",
            "com.apple.loginwindow",
            "com.agilebits.",
            "com.1password.",
            "com.bitwarden.",
            "com.keepassxc.",
            "org.keepassxc.",
            "com.dashlane.",
        ]
        .iter()
        .any(|prefix| bundle.starts_with(prefix))
    }

    pub(super) fn front_pid() -> Option<i32> {
        if unsafe { IsSecureEventInputEnabled() } != 0 {
            return None;
        }
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        let bundle = app.bundleIdentifier()?.to_string().to_ascii_lowercase();
        let pid = app.processIdentifier();
        if pid <= 0 || pid as u32 == std::process::id() || protected(&bundle) {
            return None;
        }
        Some(pid)
    }

    fn meeting(bundle: &str) -> bool {
        matches!(
            bundle,
            "us.zoom.xos" | "com.microsoft.teams" | "com.microsoft.teams2" | "com.apple.facetime"
        )
    }

    pub(super) fn read(permissions: Permissions, counter: &mut Counter) -> Sample {
        let Some(marker) = MainThreadMarker::new() else {
            counter.clear_focus_typing();
            return Sample::default();
        };
        let bundle = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .and_then(|app| app.bundleIdentifier())
            .map(|name| name.to_string().to_ascii_lowercase());
        if unsafe { IsSecureEventInputEnabled() } != 0 || bundle.as_deref().is_some_and(protected) {
            *counter = Counter::default();
            return Sample {
                protected: true,
                ..Sample::default()
            };
        }
        let Some(bundle) = bundle else {
            counter.clear_focus_typing();
            return Sample::default();
        };
        let typing = if permissions.typing {
            let count = unsafe { CGEventSourceCounterForEventType(0, 10) };
            counter.update(std::time::Instant::now(), count)
        } else {
            counter.clear_focus_typing();
            None
        };
        Sample {
            fullscreen: permissions.fullscreen.then(|| {
                NSApplication::sharedApplication(marker)
                    .currentSystemPresentationOptions()
                    .contains(NSApplicationPresentationOptions::FullScreen)
            }),
            typing,
            meeting: permissions.meeting.then(|| meeting(&bundle)),
            protected: false,
        }
    }

    pub(super) fn capabilities() -> super::PlatformPerceptionCaps {
        super::PlatformPerceptionCaps {
            platform: "macos".to_string(),
            window_category: true,
            input_rate: true,
            audio_playback: true,
            cursor_motion: true,
            system_idle: true,
        }
    }

    pub(super) fn read_perception(
        query: super::PerceptionQuery,
        counter: &mut Counter,
    ) -> super::PerceptionSample {
        let bundle = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .and_then(|app| app.bundleIdentifier())
            .map(|name| name.to_string().to_ascii_lowercase());
        if unsafe { IsSecureEventInputEnabled() } != 0 || bundle.as_deref().is_some_and(protected) {
            counter.previous_apm = None;
            return super::PerceptionSample {
                protected: true,
                ..super::PerceptionSample::default()
            };
        }
        let window_category = if query.window_category {
            bundle
                .as_deref()
                .map(|b| super::categorize_app_identifier(b).to_string())
        } else {
            None
        };
        let input_rate_apm = if query.input_rate {
            // kCGEventKeyDown(10) + kCGEventLeftMouseDown(1) 聚合事件计数，不读按键内容
            let keys = unsafe { CGEventSourceCounterForEventType(0, 10) };
            let clicks = unsafe { CGEventSourceCounterForEventType(0, 1) };
            counter.update_apm(std::time::Instant::now(), keys.saturating_add(clicks))
        } else {
            counter.previous_apm = None;
            None
        };
        let audio_playing = if query.audio_playback {
            default_output_audio_running()
        } else {
            None
        };
        super::PerceptionSample {
            window_category,
            input_rate_apm,
            audio_playing,
            protected: false,
        }
    }

    #[test]
    fn categorizes_only_known_apps() {
        assert!(protected("com.1password.1password"));
        assert!(protected("com.apple.passwords"));
        assert!(!protected("org.example.editor"));
        assert!(meeting("us.zoom.xos"));
        assert!(!meeting("us.zoom.xos.example"));
        assert_eq!(
            super::categorize_app_identifier("com.microsoft.VSCode"),
            "ide"
        );
        assert_eq!(
            super::categorize_app_identifier("com.google.Chrome"),
            "browser"
        );
        assert_eq!(
            super::categorize_app_identifier("com.spotify.client"),
            "media"
        );
        assert_eq!(super::categorize_app_identifier("us.zoom.xos"), "meeting");
        assert_eq!(
            super::categorize_app_identifier("com.tencent.xinWeChat"),
            "chat"
        );
        assert_eq!(super::categorize_app_identifier("com.unknown.app"), "other");
        let caps = capabilities();
        assert_eq!(caps.platform, "macos");
        assert!(
            caps.window_category
                && caps.input_rate
                && caps.audio_playback
                && caps.cursor_motion
                && caps.system_idle
        );
        // CoreAudio 设备状态查询在无音频硬件 CI 环境可能返回 None，在真机返回 Some(bool)，均不得崩溃
        let _ = default_output_audio_running();
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{Counter, Permissions, Sample};

    #[repr(C)]
    struct LastInputInfo {
        cb_size: u32,
        dw_time: u32,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHQueryUserNotificationState(state: *mut i32) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
        fn GetForegroundWindow() -> *mut std::ffi::c_void;
        fn GetWindowThreadProcessId(hwnd: *mut std::ffi::c_void, pid: *mut u32) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, pid: u32)
            -> *mut std::ffi::c_void;
        fn QueryFullProcessImageNameW(
            process: *mut std::ffi::c_void,
            flags: u32,
            exe_name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }

    fn protected_exe(exe_lower: &str) -> bool {
        ["1password", "bitwarden", "keepass", "dashlane", "logonui"]
            .iter()
            .any(|k| exe_lower.contains(k))
    }

    fn foreground_process_name() -> Option<String> {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) };
        unsafe { CloseHandle(handle) };
        if ok == 0 || len == 0 {
            return None;
        }
        let slice = buf.get(..len as usize)?;
        let full = String::from_utf16_lossy(slice);
        let base = full
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(&full)
            .to_ascii_lowercase();
        Some(base)
    }

    pub(super) fn read(permissions: Permissions, _: &mut Counter) -> Sample {
        let mut state = 0;
        if !permissions.fullscreen || unsafe { SHQueryUserNotificationState(&mut state) } != 0 {
            return Sample::default();
        }
        Sample {
            fullscreen: Some(matches!(state, 3 | 4)),
            ..Sample::default()
        }
    }

    pub(super) fn capabilities() -> super::PlatformPerceptionCaps {
        super::PlatformPerceptionCaps {
            platform: "windows".to_string(),
            window_category: true,
            input_rate: true,
            audio_playback: false,
            cursor_motion: true,
            system_idle: true,
        }
    }

    pub(super) fn read_perception(
        query: super::PerceptionQuery,
        counter: &mut Counter,
    ) -> super::PerceptionSample {
        let exe = foreground_process_name();
        if exe.as_deref().is_some_and(protected_exe) {
            counter.previous_win_tick = None;
            return super::PerceptionSample {
                protected: true,
                ..super::PerceptionSample::default()
            };
        }
        let window_category = if query.window_category {
            exe.as_deref()
                .map(|name| super::categorize_app_identifier(name).to_string())
        } else {
            None
        };
        let input_rate_apm = if query.input_rate {
            let mut info = LastInputInfo {
                cb_size: std::mem::size_of::<LastInputInfo>() as u32,
                dw_time: 0,
            };
            if unsafe { GetLastInputInfo(&mut info) } != 0 {
                let now = std::time::Instant::now();
                let prev = counter.previous_win_tick.replace((now, info.dw_time));
                prev.map(|(_, old_tick)| if info.dw_time != old_tick { 40.0 } else { 0.0 })
            } else {
                None
            }
        } else {
            counter.previous_win_tick = None;
            None
        };
        super::PerceptionSample {
            window_category,
            input_rate_apm,
            audio_playing: None,
            protected: false,
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    pub(super) fn read(_: super::Permissions, _: &mut super::Counter) -> super::Sample {
        super::Sample::default()
    }

    pub(super) fn capabilities() -> super::PlatformPerceptionCaps {
        super::PlatformPerceptionCaps {
            platform: std::env::consts::OS.to_string(),
            window_category: false,
            input_rate: false,
            audio_playback: false,
            cursor_motion: true,
            system_idle: false,
        }
    }

    pub(super) fn read_perception(
        _: super::PerceptionQuery,
        _: &mut super::Counter,
    ) -> super::PerceptionSample {
        super::PerceptionSample::default()
    }
}

#[tauri::command]
pub fn perception_capabilities() -> PlatformPerceptionCaps {
    platform::capabilities()
}

#[tauri::command]
pub fn sample_perception(
    window: tauri::Window,
    sampler: tauri::State<'_, Sampler>,
    query: PerceptionQuery,
) -> PerceptionSample {
    if window.label() != "character" {
        return PerceptionSample::default();
    }
    let Ok(mut counter) = sampler.0.lock() else {
        return PerceptionSample::default();
    };
    platform::read_perception(query, &mut counter)
}

#[tauri::command]
pub fn focus_platform() -> &'static str {
    std::env::consts::OS
}

#[derive(Serialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
pub fn window_bounds(pid: i32) -> Option<Bounds> {
    use core_foundation::{
        base::{CFType, TCFType},
        dictionary::CFDictionary,
        number::CFNumber,
        string::CFString,
    };
    use core_graphics::{geometry::CGRect, window::*};
    let windows = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )?;
    let owner = unsafe { CFString::wrap_under_get_rule(kCGWindowOwnerPID) };
    let layer = unsafe { CFString::wrap_under_get_rule(kCGWindowLayer) };
    let bounds = unsafe { CFString::wrap_under_get_rule(kCGWindowBounds) };
    windows.iter().find_map(|entry| {
        let dict: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule((*entry).cast()) };
        let number = |key: &CFString| dict.find(key)?.downcast::<CFNumber>()?.to_i32();
        if number(&owner)? != pid || number(&layer)? != 0 {
            return None;
        }
        let raw = dict.find(&bounds)?.downcast::<CFDictionary>()?;
        let rect = CGRect::from_dict_representation(&raw)?;
        if rect.size.width < 100.0 || rect.size.height < 80.0 {
            return None;
        }
        Some(Bounds {
            x: rect.origin.x,
            y: rect.origin.y,
            width: rect.size.width,
            height: rect.size.height,
        })
    })
}

#[tauri::command]
pub fn foreground_bounds(
    window: tauri::Window,
    enabled: bool,
    roam: bool,
    geometry: bool,
) -> Option<Bounds> {
    if window.label() != "character" || !enabled || !roam || !geometry {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        window_bounds(platform::front_pid()?)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[tauri::command]
pub fn sample_focus(
    window: tauri::Window,
    sampler: tauri::State<'_, Sampler>,
    permissions: Permissions,
) -> Sample {
    if window.label() != "character" {
        return Sample::default();
    }
    let Ok(mut counter) = sampler.0.lock() else {
        return Sample::default();
    };
    if !permissions.fullscreen && !permissions.typing && !permissions.meeting {
        counter.clear_focus_typing();
        return Sample::default();
    }
    platform::read(permissions, &mut counter)
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn counter_discards_baseline_after_revoke_gaps_and_resets() {
    use std::time::{Duration, Instant};
    let start = Instant::now();
    let later = |ms| start + Duration::from_millis(ms);
    let mut counter = Counter::default();
    assert_eq!(counter.update(start, 900), None);
    assert_eq!(counter.update(later(500), 903), Some(true));
    assert_eq!(counter.update(later(1000), 904), Some(false));
    assert_eq!(counter.update(later(1500), 1), None);
    assert_eq!(counter.update(later(5000), 123), None);
    counter = Counter::default();
    assert_eq!(counter.update(later(5500), 990), None);

    // 验证 clear_focus_typing 不破坏 sample_perception 的 APM 基线
    assert_eq!(counter.update_apm(start, 100), None);
    counter.clear_focus_typing();
    let apm = counter.update_apm(later(1000), 110);
    assert!(apm.is_some_and(|v| (v - 600.0).abs() < 1.0));
}
