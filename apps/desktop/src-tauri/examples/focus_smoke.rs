#[path = "../src/focus.rs"]
mod focus;

#[tauri::command]
fn probe_frame(label: String, png: Vec<u8>) -> Result<(), String> {
    let dir = std::env::var_os("MOCHI_PROBE_DIR").ok_or("capture disabled")?;
    if !matches!(label.as_str(), "idle" | "pose" | "nap")
        || !png.starts_with(b"\x89PNG\r\n\x1a\n")
        || png.len() > 4_000_000
    {
        return Err("invalid frame".into());
    }
    let path = std::path::PathBuf::from(dir).join(format!("{label}.png"));
    std::fs::write(path, png).map_err(|err| err.to_string())
}

#[tauri::command]
fn probe_shift(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let obstacle = app.get_webview_window("obstacle").ok_or("no test window")?;
    let mut point = obstacle.outer_position().map_err(|e| e.to_string())?;
    point.y += 32;
    obstacle.set_position(point).map_err(|e| e.to_string())
}

#[tauri::command]
fn probe_obstacle() -> Option<focus::Bounds> {
    #[cfg(target_os = "macos")]
    {
        focus::window_bounds(std::process::id() as i32)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[tauri::command]
fn probe_ready() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2::MainThreadMarker::new().is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

#[tauri::command]
fn probe_done(app: tauri::AppHandle, ok: bool, detail: String) {
    println!("focus smoke: {ok} {detail}");
    if let Some(dir) = std::env::var_os("MOCHI_PROBE_DIR") {
        let path = std::path::PathBuf::from(dir).join("native.json");
        let result = serde_json::json!({
            "ok": ok,
            "detail": serde_json::from_str::<serde_json::Value>(&detail)
                .unwrap_or(serde_json::Value::String(detail))
        });
        std::fs::write(path, result.to_string()).expect("save probe result");
    }
    if !ok {
        std::process::exit(1);
    }
    app.exit(0);
}

fn main() {
    let mut context = tauri::generate_context!();
    let window = &mut context.config_mut().app.windows[0];
    window.url = tauri::WebviewUrl::App("focus-smoke.html".into());
    window.visible = false;
    window.focus = false;
    window.center = true;
    window.always_on_top = false;
    window.width = 200.0;
    window.height = 220.0;
    if std::env::var_os("MOCHI_PROBE_DIR").is_some() {
        window.url = tauri::WebviewUrl::App("focus-smoke.html?capture=1".into());
        window.visible = true;
        window.always_on_top = cfg!(target_os = "macos");
        window.width = 320.0;
        window.height = 400.0;
    }
    tauri::Builder::default()
        .manage(focus::Sampler::default())
        .invoke_handler(tauri::generate_handler![
            probe_ready,
            probe_frame,
            probe_obstacle,
            probe_shift,
            probe_done,
            focus::sample_focus,
            focus::focus_platform,
            focus::foreground_bounds,
            focus::perception_capabilities,
            focus::sample_perception,
        ])
        .setup(|_app| {
            #[cfg(target_os = "macos")]
            if std::env::var_os("MOCHI_PROBE_DIR").is_some() {
                use tauri::Manager;
                let character = _app.get_webview_window("character").unwrap();
                let monitor = character.current_monitor()?.unwrap();
                let work = monitor.work_area();
                let scale = monitor.scale_factor();
                let x = (work.position.x as f64 + work.size.width as f64 * 0.12) / scale;
                let y = character.outer_position()?.y as f64 / scale + 278.0;
                tauri::WebviewWindowBuilder::new(
                    _app,
                    "obstacle",
                    tauri::WebviewUrl::App("focus-smoke.html?obstacle=1".into()),
                )
                .title("Mochi test")
                .decorations(false)
                .focused(false)
                .position(x, y)
                .inner_size(work.size.width as f64 * 0.76 / scale, 100.0)
                .build()?;
            }
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(60));
                eprintln!("focus smoke timeout");
                std::process::exit(2);
            });
            Ok(())
        })
        .run(context)
        .expect("run isolated webview");
}
