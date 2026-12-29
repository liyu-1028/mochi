//! 持久自我状态库 Schema v1 与跨平台时间格式工具（零外部时间依赖）。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

pub const CURRENT_SCHEMA_VERSION: u32 = 1;
pub const MAX_RETAINED_TRACE_EVENTS: usize = 2000;
pub const MAX_DAILY_SNAPSHOTS: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PadVector {
    pub p: f64,
    pub a: f64,
    pub d: f64,
}

impl Default for PadVector {
    fn default() -> Self {
        Self {
            p: 0.1,
            a: 0.0,
            d: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonalitySliders {
    pub liveliness: f64,
    pub clinginess: f64,
    pub curiosity: f64,
    pub emotionality: f64,
}

impl Default for PersonalitySliders {
    fn default() -> Self {
        Self {
            liveliness: 50.0,
            clinginess: 50.0,
            curiosity: 60.0,
            emotionality: 50.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonalityParams {
    pub baseline_pleasure: f64,
    pub baseline_arousal: f64,
    pub reactivity: f64,
    pub damping: f64,
    pub expressiveness: f64,
    pub tempo: f64,
    pub sociability: f64,
    pub curiosity_trait: f64,
}

impl Default for PersonalityParams {
    fn default() -> Self {
        Self {
            baseline_pleasure: 0.5,
            baseline_arousal: 0.5,
            reactivity: 0.5,
            damping: 0.5,
            expressiveness: 0.5,
            tempo: 0.5,
            sociability: 0.5,
            curiosity_trait: 0.6,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersonalityState {
    #[serde(default)]
    pub sliders: PersonalitySliders,
    #[serde(default)]
    pub params: PersonalityParams,
    #[serde(default)]
    pub drift: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NeedsState {
    pub energy: f64,
    pub curiosity: f64,
    pub social: f64,
}

impl Default for NeedsState {
    fn default() -> Self {
        Self {
            energy: 75.0,
            curiosity: 50.0,
            social: 30.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct MoodState {
    #[serde(default)]
    pub fast: PadVector,
    #[serde(default)]
    pub slow: PadVector,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RelationState {
    pub familiarity: f64,
    pub trust: f64,
    pub closeness: f64,
    #[serde(default)]
    pub ignored_proactive_count: u32,
    #[serde(default)]
    pub last_interaction_ms: Option<i64>,
}

impl Default for RelationState {
    fn default() -> Self {
        Self {
            familiarity: 20.0,
            trust: 30.0,
            closeness: 25.0,
            ignored_proactive_count: 0,
            last_interaction_ms: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PerceptionPermissions {
    pub window_category: bool,
    pub input_rate: bool,
    pub audio_playback: bool,
    pub cursor_motion: bool,
    pub system_idle: bool,
}

impl Default for PerceptionPermissions {
    fn default() -> Self {
        Self {
            window_category: false,
            input_rate: false,
            audio_playback: false,
            cursor_motion: true,
            system_idle: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectState {
    pub id: String,
    pub name: String,
    pub progress: f64,
    pub interest: f64,
    pub updated_at_ms: i64,
    pub status: String,
    #[serde(default)]
    pub completed_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BehaviorStat {
    #[serde(default)]
    pub recent_count: u32,
    #[serde(default)]
    pub total_seconds: f64,
    #[serde(default)]
    pub last_played_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SelfNarrative {
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub relation_note: String,
    #[serde(default)]
    pub mood_word: String,
    #[serde(default)]
    pub next_ideas: Vec<String>,
    #[serde(default)]
    pub updated_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SelfState {
    pub version: u32,
    pub updated_at_ms: i64,
    pub last_seen_at_ms: i64,
    #[serde(default)]
    pub personality: PersonalityState,
    #[serde(default)]
    pub needs: NeedsState,
    #[serde(default)]
    pub mood: MoodState,
    #[serde(default)]
    pub relation: RelationState,
    #[serde(default)]
    pub permissions: PerceptionPermissions,
    #[serde(default)]
    pub projects: Vec<ProjectState>,
    #[serde(default)]
    pub behavior_stats: BTreeMap<String, BehaviorStat>,
    #[serde(default)]
    pub self_narrative: SelfNarrative,
    #[serde(default)]
    pub last_reflection_at_ms: Option<i64>,
    #[serde(default)]
    pub session_count: u32,
}

impl SelfState {
    pub fn default_at(now_ms: i64) -> Self {
        Self {
            version: CURRENT_SCHEMA_VERSION,
            updated_at_ms: now_ms,
            last_seen_at_ms: now_ms,
            personality: PersonalityState::default(),
            needs: NeedsState::default(),
            mood: MoodState::default(),
            relation: RelationState::default(),
            permissions: PerceptionPermissions::default(),
            projects: Vec::new(),
            behavior_stats: BTreeMap::new(),
            self_narrative: SelfNarrative::default(),
            last_reflection_at_ms: None,
            session_count: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SelfStateEvent {
    pub id: String,
    pub ts_ms: i64,
    pub kind: String,
    pub source: String,
    #[serde(default)]
    pub rule: Option<String>,
    pub summary: String,
    #[serde(default)]
    pub delta: Option<serde_json::Value>,
    #[serde(default)]
    pub meta: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoadReport {
    pub state: SelfState,
    pub recovered_from_snapshot: bool,
    pub migrated_from: Option<u32>,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub root_dir: String,
    pub schema_version: u32,
    pub state_exists: bool,
    pub snapshot_count: usize,
    pub event_file_count: usize,
    pub total_bytes: u64,
}

pub fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Howard Hinnant 无溢出公历换算（UTC）：epoch 毫秒 → (year, month, day)。
pub fn epoch_ms_to_ymd(ts_ms: i64) -> (i32, u32, u32) {
    let days = ts_ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year as i32, m as u32, d as u32)
}

pub fn format_date_ymd(ts_ms: i64) -> String {
    let (y, m, d) = epoch_ms_to_ymd(ts_ms);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn format_month_ym(ts_ms: i64) -> String {
    let (y, m, _) = epoch_ms_to_ymd(ts_ms);
    format!("{y:04}-{m:02}")
}
