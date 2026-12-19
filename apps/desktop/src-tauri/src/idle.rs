#[cfg(target_os = "macos")]
fn idle_ms() -> Option<u64> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
    }
    let seconds = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
    (seconds.is_finite() && seconds >= 0.0).then_some((seconds * 1000.0) as u64)
}

#[cfg(target_os = "windows")]
fn idle_ms() -> Option<u64> {
    #[repr(C)]
    struct LastInput {
        size: u32,
        tick: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetLastInputInfo(info: *mut LastInput) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut info = LastInput {
        size: std::mem::size_of::<LastInput>() as u32,
        tick: 0,
    };
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    Some(unsafe { GetTickCount() }.wrapping_sub(info.tick) as u64)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn idle_ms() -> Option<u64> {
    None
}

#[tauri::command]
pub fn system_idle_ms(window: tauri::Window) -> Option<u64> {
    if window.label() != "character" {
        return None;
    }
    idle_ms()
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests {
    #[test]
    fn system_idle_duration_is_available() {
        assert!(super::idle_ms().is_some());
    }
}
