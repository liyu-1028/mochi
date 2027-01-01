//! 持久自我状态库本地文件存储（单写者互斥锁 + 跨平台崩溃安全原子落盘 + 快照与损坏恢复）。

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use super::migrate::migrate_value;
use super::schema::{
    format_date_ymd, format_month_ym, now_epoch_ms, HealthReport, LoadReport, SelfNarrative,
    SelfState, SelfStateEvent, CURRENT_SCHEMA_VERSION, MAX_DAILY_SNAPSHOTS,
    MAX_RETAINED_TRACE_EVENTS,
};

const STATE_FILE_NAME: &str = "state.json";
const SNAPSHOTS_DIR_NAME: &str = "snapshots";

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 磁盘持久化存储实现，所有写操作经内部互斥锁串行化。
pub struct SelfStateStore {
    root: PathBuf,
    lock: Mutex<()>,
}

impl SelfStateStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            lock: Mutex::new(()),
        }
    }

    fn state_path(&self) -> PathBuf {
        self.root.join(STATE_FILE_NAME)
    }

    fn snapshots_dir(&self) -> PathBuf {
        self.root.join(SNAPSHOTS_DIR_NAME)
    }

    fn ensure_dirs(&self) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| format!("创建 selfstate 目录失败：{e}"))?;
        fs::create_dir_all(self.snapshots_dir())
            .map_err(|e| format!("创建 snapshots 目录失败：{e}"))?;
        Ok(())
    }

    /// 读取状态主体；首次运行返回默认值；若主文件损坏则回退到最近有效快照并写回主文件。
    pub fn load(&self, now_ms: i64) -> Result<LoadReport, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        self.load_locked(now_ms)
    }

    fn load_locked(&self, now_ms: i64) -> Result<LoadReport, String> {
        self.ensure_dirs()?;
        let path = self.state_path();

        let raw_bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                return Ok(LoadReport {
                    state: SelfState::default_at(now_ms),
                    recovered_from_snapshot: false,
                    migrated_from: None,
                    warning: None,
                });
            }
            Err(err) => {
                // 瞬时占用/权限错误不得静默回退默认空状态，防止后续自动保存覆盖完好的原文件
                return Err(format!("读取 state.json 失败：{err}"));
            }
        };

        let parsed: serde_json::Value = match serde_json::from_slice(&raw_bytes) {
            Ok(val) => val,
            Err(err) => {
                self.quarantine_corrupt_file(&path, now_ms);
                return Ok(self.recover_and_persist_snapshot(
                    &path,
                    now_ms,
                    format!("state.json 解析损坏：{err}"),
                ));
            }
        };

        match migrate_value(parsed, now_ms) {
            Ok((state, migrated_from)) => {
                if let Some(old_ver) = migrated_from {
                    // 迁移前先保留原始快照，再原子写回迁移后状态
                    let snap_name = format!("pre-migrate-v{old_ver}-{now_ms}.json");
                    let _ = atomic_write_bytes(&self.snapshots_dir().join(snap_name), &raw_bytes);
                    let encoded = serde_json::to_vec_pretty(&state)
                        .map_err(|e| format!("序列化迁移状态失败：{e}"))?;
                    atomic_write_bytes(&path, &encoded)?;
                }
                Ok(LoadReport {
                    state,
                    recovered_from_snapshot: false,
                    migrated_from,
                    warning: None,
                })
            }
            Err(err) => {
                self.quarantine_corrupt_file(&path, now_ms);
                Ok(
                    self.recover_and_persist_snapshot(
                        &path,
                        now_ms,
                        format!("状态迁移失败：{err}"),
                    ),
                )
            }
        }
    }

    /// 崩溃安全写入状态主体，并在每日首次写入前留存快照（最多保留最近 3 天）。
    pub fn save(&self, state: SelfState, now_ms: i64) -> Result<SelfState, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        self.save_locked(state, now_ms)
    }

    fn save_locked(&self, mut state: SelfState, now_ms: i64) -> Result<SelfState, String> {
        self.ensure_dirs()?;

        state.version = CURRENT_SCHEMA_VERSION;
        state.updated_at_ms = now_ms;
        if state.last_seen_at_ms == 0 {
            state.last_seen_at_ms = now_ms;
        }

        let path = self.state_path();
        if path.exists() {
            self.maybe_create_daily_snapshot(&path, now_ms);
        }

        let encoded =
            serde_json::to_vec_pretty(&state).map_err(|e| format!("序列化状态失败：{e}"))?;
        atomic_write_bytes(&path, &encoded)?;
        Ok(state)
    }

    /// 追加一条 JSONL 事件/溯源记录至对应月份日志文件。
    pub fn append_event(&self, event: &SelfStateEvent) -> Result<(), String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        self.ensure_dirs()?;

        let month = format_month_ym(event.ts_ms);
        let log_path = self.root.join(format!("events-{month}.jsonl"));
        let mut line =
            serde_json::to_string(event).map_err(|e| format!("序列化事件记录失败：{e}"))?;
        line.push('\n');

        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("打开事件日志失败：{e}"))?;
        file.write_all(line.as_bytes())
            .map_err(|e| format!("写入事件日志失败：{e}"))?;
        file.sync_data()
            .map_err(|e| format!("刷新事件日志失败：{e}"))?;
        Ok(())
    }

    /// 按时间倒序读取最近 `limit` 条事件，可选按 `kind` 过滤。
    pub fn recent_events(
        &self,
        limit: usize,
        kind_filter: Option<&str>,
    ) -> Result<Vec<SelfStateEvent>, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        Ok(self.recent_events_locked(limit, kind_filter))
    }

    fn recent_events_locked(&self, limit: usize, kind_filter: Option<&str>) -> Vec<SelfStateEvent> {
        if limit == 0 || !self.root.exists() {
            return Vec::new();
        }
        let capped = limit.min(MAX_RETAINED_TRACE_EVENTS);
        let mut files = self.list_event_files();
        // 按文件名倒序（events-YYYY-MM.jsonl），优先读最近月份
        files.sort();
        files.reverse();

        let mut collected: Vec<SelfStateEvent> = Vec::with_capacity(capped);
        let mut line_buf = Vec::new();
        for path in files {
            let need = capped.saturating_sub(collected.len());
            if need == 0 {
                break;
            }
            let Ok(file) = File::open(&path) else {
                continue;
            };
            let mut reader = BufReader::new(file);
            // 仅维护尾部滑动窗口，避免整月全量反序列化；按字节逐行读取，单行损坏/非法 UTF-8 仅跳过不截断后续日志
            let mut window: VecDeque<SelfStateEvent> = VecDeque::with_capacity(need);
            loop {
                line_buf.clear();
                match reader.read_until(b'\n', &mut line_buf) {
                    Ok(0) => break,
                    Ok(_) => {
                        let Ok(text) = std::str::from_utf8(&line_buf) else {
                            continue;
                        };
                        let trimmed = text.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(evt) = serde_json::from_str::<SelfStateEvent>(trimmed) {
                            if kind_filter.is_none_or(|k| evt.kind == k) {
                                if window.len() == need {
                                    window.pop_front();
                                }
                                window.push_back(evt);
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            while let Some(evt) = window.pop_back() {
                collected.push(evt);
                if collected.len() >= capped {
                    break;
                }
            }
        }
        collected
    }

    /// 导出完整快照 JSON（单次持锁确保状态与事件日志原子一致）。
    pub fn export_json(&self, now_ms: i64) -> Result<String, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        let loaded = self.load_locked(now_ms)?;
        let events = self.recent_events_locked(MAX_RETAINED_TRACE_EVENTS, None);
        let bundle = serde_json::json!({
            "exportedAtMs": now_ms,
            "schemaVersion": CURRENT_SCHEMA_VERSION,
            "state": loaded.state,
            "recentEvents": events,
        });
        serde_json::to_string_pretty(&bundle).map_err(|e| format!("序列化导出 JSON 失败：{e}"))
    }

    /// 恢复默认状态（清空项目、关系、漂移与自我叙述，保留备份快照）。
    pub fn reset_default(&self, now_ms: i64) -> Result<SelfState, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        let fresh = SelfState::default_at(now_ms);
        self.save_locked(fresh, now_ms)
    }

    /// 清除情景记忆与自我叙述（单次持锁，删除事件日志并传播非 NotFound 错误）。
    pub fn clear_memories(&self, now_ms: i64) -> Result<SelfState, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        let mut loaded = self.load_locked(now_ms)?;
        for path in self.list_event_files() {
            if let Err(err) = fs::remove_file(&path) {
                if err.kind() != io::ErrorKind::NotFound {
                    return Err(format!("删除事件日志 {} 失败：{err}", path.display()));
                }
            }
        }
        loaded.state.self_narrative = SelfNarrative::default();
        loaded.state.last_reflection_at_ms = None;
        self.save_locked(loaded.state, now_ms)
    }

    pub fn health(&self) -> Result<HealthReport, String> {
        let _guard = self.lock.lock().map_err(|_| "状态锁异常".to_string())?;
        let state_path = self.state_path();
        let state_exists = state_path.is_file();
        let snapshots = self.list_snapshot_files();
        let event_files = self.list_event_files();

        let mut total_bytes = state_path.metadata().map(|m| m.len()).unwrap_or(0);
        for p in snapshots.iter().chain(event_files.iter()) {
            total_bytes += p.metadata().map(|m| m.len()).unwrap_or(0);
        }

        Ok(HealthReport {
            root_dir: self.root.display().to_string(),
            schema_version: CURRENT_SCHEMA_VERSION,
            state_exists,
            snapshot_count: snapshots.len(),
            event_file_count: event_files.len(),
            total_bytes,
        })
    }

    fn maybe_create_daily_snapshot(&self, state_path: &Path, now_ms: i64) {
        let day = format_date_ymd(now_ms);
        let snap_path = self.snapshots_dir().join(format!("daily-{day}.json"));
        if snap_path.exists() {
            return;
        }
        if let Ok(bytes) = fs::read(state_path) {
            if atomic_write_bytes(&snap_path, &bytes).is_ok() {
                self.prune_daily_snapshots();
            }
        }
    }

    fn prune_daily_snapshots(&self) {
        let mut dailies: Vec<PathBuf> = self
            .list_snapshot_files()
            .into_iter()
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("daily-") && n.ends_with(".json"))
            })
            .collect();
        dailies.sort();
        if dailies.len() <= MAX_DAILY_SNAPSHOTS {
            return;
        }
        let excess = dailies.len() - MAX_DAILY_SNAPSHOTS;
        for old in dailies.into_iter().take(excess) {
            let _ = fs::remove_file(old);
        }
    }

    fn quarantine_corrupt_file(&self, path: &Path, now_ms: i64) {
        let backup = self.root.join(format!("state.corrupt-{now_ms}.json"));
        let _ = fs::rename(path, backup);
    }

    fn recover_and_persist_snapshot(
        &self,
        state_path: &Path,
        now_ms: i64,
        reason: String,
    ) -> LoadReport {
        let mut report = self.recover_from_snapshots(now_ms, reason);
        if report.recovered_from_snapshot {
            // 将恢复出的快照立即原子写回 state.json，避免后续 load()/export_json() 命中 NotFound 变为空状态
            if let Ok(encoded) = serde_json::to_vec_pretty(&report.state) {
                if let Err(err) = atomic_write_bytes(state_path, &encoded) {
                    let prev = report.warning.take().unwrap_or_default();
                    report.warning = Some(format!("{prev}（写回主文件失败：{err}）"));
                }
            }
        }
        report
    }

    fn recover_from_snapshots(&self, now_ms: i64, reason: String) -> LoadReport {
        let mut snapshots = self.list_snapshot_files();
        snapshots.sort_by_key(|p| {
            p.metadata()
                .and_then(|m| m.modified())
                .ok()
                .map(|t| (t, p.file_name().map(|n| n.to_os_string())))
        });
        snapshots.reverse();

        for snap in snapshots {
            let Ok(bytes) = fs::read(&snap) else {
                continue;
            };
            let Ok(parsed) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                continue;
            };
            if let Ok((state, migrated_from)) = migrate_value(parsed, now_ms) {
                return LoadReport {
                    state,
                    recovered_from_snapshot: true,
                    migrated_from,
                    warning: Some(format!(
                        "{reason}；已从快照 {} 恢复",
                        snap.file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("unknown")
                    )),
                };
            }
        }

        LoadReport {
            state: SelfState::default_at(now_ms),
            recovered_from_snapshot: false,
            migrated_from: None,
            warning: Some(format!("{reason}；未找到可用快照，已回退默认状态")),
        }
    }

    fn list_snapshot_files(&self) -> Vec<PathBuf> {
        let Ok(entries) = fs::read_dir(self.snapshots_dir()) else {
            return Vec::new();
        };
        entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "json"))
            .collect()
    }

    fn list_event_files(&self) -> Vec<PathBuf> {
        let Ok(entries) = fs::read_dir(&self.root) else {
            return Vec::new();
        };
        entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("events-") && n.ends_with(".jsonl"))
            })
            .collect()
    }
}

/// 跨平台崩溃安全写入：写同目录临时文件 + `sync_all()` + 原子替换。
fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "目标路径缺少父目录".to_string())?;
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("state.json");
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        let mut tmp = File::create(&tmp_path).map_err(|e| format!("创建临时文件失败：{e}"))?;
        tmp.write_all(bytes)
            .map_err(|e| format!("写入临时文件失败：{e}"))?;
        tmp.sync_all()
            .map_err(|e| format!("刷盘临时文件失败：{e}"))?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    replace_file_cross_platform(&tmp_path, target).inspect_err(|_| {
        let _ = fs::remove_file(&tmp_path);
    })
}

fn replace_file_cross_platform(tmp_path: &Path, target: &Path) -> Result<(), String> {
    // Rust std::fs::rename 在 POSIX (rename) 与 Windows (ReplaceIfExists=TRUE) 均单步原子覆盖目标文件
    fs::rename(tmp_path, target).map_err(|e| format!("原子替换状态文件失败：{e}"))
}

pub fn default_now_ms() -> i64 {
    now_epoch_ms()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::selfstate::schema::ProjectState;

    fn temp_store(tag: &str) -> (SelfStateStore, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("mochi-selfstate-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        (SelfStateStore::new(dir.clone()), dir)
    }

    #[test]
    fn 首次加载返回默认值且保存后可完整往返() {
        let (store, dir) = temp_store("roundtrip");
        let t0 = 1_767_000_000_000; // 2025-12-29
        let first = store.load(t0).unwrap();
        assert_eq!(first.state.version, CURRENT_SCHEMA_VERSION);
        assert!(!first.recovered_from_snapshot);
        assert!(first.warning.is_none());

        let mut next = first.state;
        next.needs.energy = 42.5;
        next.relation.trust = 66.0;
        next.projects.push(ProjectState {
            id: "read_book".to_string(),
            name: "看书".to_string(),
            progress: 12.0,
            interest: 0.8,
            updated_at_ms: t0,
            status: "active".to_string(),
            completed_count: 1,
        });
        store.save(next.clone(), t0 + 1000).unwrap();

        let reloaded = store.load(t0 + 2000).unwrap();
        assert_eq!(reloaded.state.needs.energy, 42.5);
        assert_eq!(reloaded.state.relation.trust, 66.0);
        assert_eq!(reloaded.state.projects.len(), 1);
        assert_eq!(reloaded.state.projects[0].id, "read_book");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 每日快照最多保留三天且主文件损坏可自动回退() {
        let (store, dir) = temp_store("snapshot-recover");
        let day_ms = 86_400_000_i64;
        let base = 1_767_000_000_000_i64;

        for i in 0..5 {
            let mut s = SelfState::default_at(base + i * day_ms);
            s.needs.curiosity = 10.0 * (i as f64 + 1.0);
            store.save(s, base + i * day_ms).unwrap();
        }
        // 写入 5 天，触发 4 次每日快照，但最多保留 3 天
        let health = store.health().unwrap();
        assert_eq!(health.snapshot_count, MAX_DAILY_SNAPSHOTS);

        // 破坏主文件
        fs::write(dir.join(STATE_FILE_NAME), b"{corrupt json").unwrap();
        let recovered = store.load(base + 5 * day_ms).unwrap();
        assert!(recovered.recovered_from_snapshot);
        assert!(recovered.warning.is_some());
        assert!(recovered.state.needs.curiosity >= 30.0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 迁移_v0_到_v1_前留存快照并拒绝未知高版本() {
        let (store, dir) = temp_store("migrate");
        fs::create_dir_all(&dir).unwrap();
        let t0 = 1_767_000_000_000_i64;

        // 写入无 version 的 v0 文件
        fs::write(
            dir.join(STATE_FILE_NAME),
            r#"{"needs":{"energy":61.0,"curiosity":55.0,"social":20.0}}"#,
        )
        .unwrap();
        let loaded = store.load(t0).unwrap();
        assert_eq!(loaded.migrated_from, Some(0));
        assert_eq!(loaded.state.version, CURRENT_SCHEMA_VERSION);
        assert_eq!(loaded.state.needs.energy, 61.0);
        assert!(store.health().unwrap().snapshot_count >= 1);

        // 写入未知高版本 v99，应回退到最近有效快照（刚保留的迁移前快照）
        fs::write(dir.join(STATE_FILE_NAME), r#"{"version":99}"#).unwrap();
        let fallback = store.load(t0 + 1000).unwrap();
        assert!(fallback.recovered_from_snapshot);
        assert!(fallback
            .warning
            .as_deref()
            .unwrap_or_default()
            .contains("高于当前支持版本"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 事件日志按月滚动且支持倒序过滤与清除记忆() {
        let (store, dir) = temp_store("events");
        let nov_ms = 1_763_000_000_000_i64; // 2025-11
        let dec_ms = 1_766_000_000_000_i64; // 2025-12

        store
            .append_event(&SelfStateEvent {
                id: "e1".to_string(),
                ts_ms: nov_ms,
                kind: "episode".to_string(),
                source: "touch".to_string(),
                rule: Some("pet_head".to_string()),
                summary: "被轻抚头顶".to_string(),
                delta: None,
                meta: None,
            })
            .unwrap();
        store
            .append_event(&SelfStateEvent {
                id: "e2".to_string(),
                ts_ms: dec_ms,
                kind: "trace".to_string(),
                source: "utility".to_string(),
                rule: Some("commit_read".to_string()),
                summary: "切换到看书".to_string(),
                delta: None,
                meta: None,
            })
            .unwrap();

        assert_eq!(store.health().unwrap().event_file_count, 2);
        let all = store.recent_events(10, None).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].id, "e2");
        assert_eq!(all[1].id, "e1");

        let only_ep = store.recent_events(10, Some("episode")).unwrap();
        assert_eq!(only_ep.len(), 1);
        assert_eq!(only_ep[0].id, "e1");

        let exported = store.export_json(dec_ms + 1000).unwrap();
        assert!(exported.contains("被轻抚头顶"));

        let mut st = store.load(dec_ms + 2000).unwrap().state;
        st.personality.sliders.curiosity = 88.0;
        st.self_narrative.summary = "今天很开心".to_string();
        store.save(st, dec_ms + 2000).unwrap();

        let cleared = store.clear_memories(dec_ms + 3000).unwrap();
        assert_eq!(cleared.personality.sliders.curiosity, 88.0);
        assert!(cleared.self_narrative.summary.is_empty());
        assert!(store.recent_events(10, None).unwrap().is_empty());

        let reset = store.reset_default(dec_ms + 4000).unwrap();
        assert_eq!(reset.personality.sliders.curiosity, 60.0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 快照恢复自动写回主文件且坏行不截断同月后续日志() {
        let (store, dir) = temp_store("recover_and_utf8");
        let t0 = 1_767_000_000_000_i64;
        let mut s = SelfState::default_at(t0);
        s.session_count = 7;
        store.save(s.clone(), t0).unwrap();
        // 第二次保存生成 daily 快照
        s.session_count = 8;
        store.save(s, t0 + 1000).unwrap();

        // 破坏主文件：首次 load 应从快照恢复并立即写回 state.json
        fs::write(dir.join(STATE_FILE_NAME), b"{corrupt").unwrap();
        let rec = store.load(t0 + 2000).unwrap();
        assert!(rec.recovered_from_snapshot);
        assert_eq!(rec.state.session_count, 7);
        assert!(dir.join(STATE_FILE_NAME).is_file());

        // 二次 load 不应因缺少 state.json 退回默认值
        let second = store.load(t0 + 3000).unwrap();
        assert!(!second.recovered_from_snapshot);
        assert_eq!(second.state.session_count, 7);

        // 向同月事件日志写入「合法行 + 损坏非 UTF-8 行 + 合法新行」，必须读到两条合法事件
        let month = format_month_ym(t0);
        let log_path = dir.join(format!("events-{month}.jsonl"));
        let e1 = serde_json::to_string(&SelfStateEvent {
            id: "ok-1".to_string(),
            ts_ms: t0,
            kind: "trace".to_string(),
            source: "test".to_string(),
            rule: None,
            summary: "第一条".to_string(),
            delta: None,
            meta: None,
        })
        .unwrap();
        let e2 = serde_json::to_string(&SelfStateEvent {
            id: "ok-2".to_string(),
            ts_ms: t0 + 100,
            kind: "trace".to_string(),
            source: "test".to_string(),
            rule: None,
            summary: "第二条".to_string(),
            delta: None,
            meta: None,
        })
        .unwrap();
        let mut raw = Vec::new();
        raw.extend_from_slice(e1.as_bytes());
        raw.push(b'\n');
        raw.extend_from_slice(&[0xff, 0xfe, b'{', b'\n']);
        raw.extend_from_slice(e2.as_bytes());
        raw.push(b'\n');
        fs::write(&log_path, raw).unwrap();

        let events = store.recent_events(10, None).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].id, "ok-2");
        assert_eq!(events[1].id, "ok-1");
        let _ = fs::remove_dir_all(&dir);
    }
}
