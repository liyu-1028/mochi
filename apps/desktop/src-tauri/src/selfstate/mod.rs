//! 持久自我状态库 Tauri 命令入口（桌面端为唯一真相源）。

pub mod migrate;
pub mod schema;
pub mod store;

use std::sync::OnceLock;

use tauri::AppHandle;

use crate::datadir;
use schema::{HealthReport, LoadReport, SelfState, SelfStateEvent};
use store::{default_now_ms, SelfStateStore};

/// 进程级单写者状态库句柄（首次访问时按 datadir 惰性初始化）。
#[derive(Default)]
pub struct SelfStateManager {
    store: OnceLock<SelfStateStore>,
}

impl SelfStateManager {
    fn get_or_init(&self, app: &AppHandle) -> Result<&SelfStateStore, String> {
        if let Some(store) = self.store.get() {
            return Ok(store);
        }
        let base =
            datadir::resolve_data_dir(app).ok_or_else(|| "无法解析本地数据目录".to_string())?;
        let created = SelfStateStore::new(base.join("selfstate"));
        Ok(self.store.get_or_init(|| created))
    }
}

#[tauri::command]
pub fn selfstate_load(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
) -> Result<LoadReport, String> {
    manager.get_or_init(&app)?.load(default_now_ms())
}

#[tauri::command]
pub fn selfstate_save(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
    state: SelfState,
) -> Result<SelfState, String> {
    manager.get_or_init(&app)?.save(state, default_now_ms())
}

#[tauri::command]
pub fn selfstate_append_event(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
    event: SelfStateEvent,
) -> Result<(), String> {
    manager.get_or_init(&app)?.append_event(&event)
}

#[tauri::command]
pub fn selfstate_recent_events(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
    limit: usize,
    kind: Option<String>,
) -> Result<Vec<SelfStateEvent>, String> {
    manager
        .get_or_init(&app)?
        .recent_events(limit, kind.as_deref())
}

#[tauri::command]
pub fn selfstate_export_json(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
) -> Result<String, String> {
    manager.get_or_init(&app)?.export_json(default_now_ms())
}

#[tauri::command]
pub fn selfstate_reset(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
) -> Result<SelfState, String> {
    manager.get_or_init(&app)?.reset_default(default_now_ms())
}

#[tauri::command]
pub fn selfstate_clear_memories(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
) -> Result<SelfState, String> {
    manager.get_or_init(&app)?.clear_memories(default_now_ms())
}

#[tauri::command]
pub fn selfstate_health(
    app: AppHandle,
    manager: tauri::State<'_, SelfStateManager>,
) -> Result<HealthReport, String> {
    manager.get_or_init(&app)?.health()
}
