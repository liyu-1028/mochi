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

#[derive(Default)]
pub struct Sampler(Mutex<Counter>);

#[derive(Default)]
struct Counter {
    #[cfg(target_os = "macos")]
    previous: Option<(std::time::Instant, u32)>,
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
            *counter = Counter::default();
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
            *counter = Counter::default();
            return Sample::default();
        };
        let typing = if permissions.typing {
            let count = unsafe { CGEventSourceCounterForEventType(0, 10) };
            counter.update(std::time::Instant::now(), count)
        } else {
            *counter = Counter::default();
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

    #[test]
    fn categorizes_only_known_apps() {
        assert!(protected("com.1password.1password"));
        assert!(protected("com.apple.passwords"));
        assert!(!protected("org.example.editor"));
        assert!(meeting("us.zoom.xos"));
        assert!(!meeting("us.zoom.xos.example"));
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{Counter, Permissions, Sample};

    #[link(name = "shell32")]
    extern "system" {
        fn SHQueryUserNotificationState(state: *mut i32) -> i32;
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
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    pub(super) fn read(_: super::Permissions, _: &mut super::Counter) -> super::Sample {
        super::Sample::default()
    }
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
        *counter = Counter::default();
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
}
