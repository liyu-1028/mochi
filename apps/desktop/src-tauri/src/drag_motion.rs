//! 原生拖拽窗口位移差分与速度/加速度推流（S1-5，跨 macOS 与 Windows，零额外依赖）。
//!
//! 解决 OS 原生 `startDragging()` 期间 WebView 收不到连续指针速度和拖拽结束信号的痛点：
//! - 监听 `character` 窗口 `WindowEvent::Moved`，计算物理位移速度 `(vx, vy)` 与低通加速度 `(ax, ay)`；
//! - 向前端推送 `mochi:window-motion` 事件驱动拖拽悬垂与重心滞后；
//! - 静默超过 `DRAG_IDLE_END_MS` 后自动发出 `ended: true` 事件，为落地缓冲提供确定结束信号。

use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const WINDOW_MOTION_EVENT: &str = "mochi:window-motion";
const DRAG_IDLE_END_MS: u64 = 140;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowMotionPayload {
    pub x: i32,
    pub y: i32,
    pub vx: f64,
    pub vy: f64,
    pub ax: f64,
    pub ay: f64,
    pub dragging: bool,
    pub ended: bool,
}

#[derive(Default)]
struct MotionInner {
    last_pos: Option<(i32, i32)>,
    last_at: Option<Instant>,
    vx: f64,
    vy: f64,
    ax: f64,
    ay: f64,
    active: bool,
}

#[derive(Default)]
pub struct DragMotionTracker {
    inner: Mutex<MotionInner>,
    seq: AtomicU64,
}

impl DragMotionTracker {
    /// 纯状态更新：注入时间点便于确定性单测；返回本次位移对应的速度/加速度负载。
    pub fn record_move_at(&self, x: i32, y: i32, now: Instant) -> Option<WindowMotionPayload> {
        let mut st = self.inner.lock().ok()?;
        let Some((px, py)) = st.last_pos else {
            st.last_pos = Some((x, y));
            st.last_at = Some(now);
            return None;
        };
        if px == x && py == y {
            return None;
        }
        let dt = st
            .last_at
            .map(|prev| now.saturating_duration_since(prev).as_secs_f64())
            .unwrap_or(0.016);

        if dt > 0.4 {
            // 间隔较长视为新一次移动起点，重置旧速度避免尖峰
            st.vx = 0.0;
            st.vy = 0.0;
            st.ax = 0.0;
            st.ay = 0.0;
        } else {
            let safe_dt = dt.max(0.004);
            let raw_vx = f64::from(x - px) / safe_dt;
            let raw_vy = f64::from(y - py) / safe_dt;
            let alpha = 0.45;
            let next_vx = st.vx + (raw_vx - st.vx) * alpha;
            let next_vy = st.vy + (raw_vy - st.vy) * alpha;
            let raw_ax = (next_vx - st.vx) / safe_dt;
            let raw_ay = (next_vy - st.vy) / safe_dt;
            st.ax = (st.ax + (raw_ax - st.ax) * 0.35).clamp(-12_000.0, 12_000.0);
            st.ay = (st.ay + (raw_ay - st.ay) * 0.35).clamp(-12_000.0, 12_000.0);
            st.vx = next_vx.clamp(-6_000.0, 6_000.0);
            st.vy = next_vy.clamp(-6_000.0, 6_000.0);
        }

        st.last_pos = Some((x, y));
        st.last_at = Some(now);
        st.active = true;

        Some(WindowMotionPayload {
            x,
            y,
            vx: st.vx,
            vy: st.vy,
            ax: st.ax,
            ay: st.ay,
            dragging: true,
            ended: false,
        })
    }

    /// 结束当前拖拽周期并返回落地结束事件负载（若已结束则返回 None）。
    pub fn finish_if_idle(&self) -> Option<WindowMotionPayload> {
        let mut st = self.inner.lock().ok()?;
        if !st.active {
            return None;
        }
        let (x, y) = st.last_pos.unwrap_or((0, 0));
        let last_vx = st.vx;
        let last_vy = st.vy;
        st.vx = 0.0;
        st.vy = 0.0;
        st.ax = 0.0;
        st.ay = 0.0;
        st.active = false;
        Some(WindowMotionPayload {
            x,
            y,
            vx: last_vx,
            vy: last_vy,
            ax: 0.0,
            ay: 0.0,
            dragging: false,
            ended: true,
        })
    }

    /// Tauri 窗口移动事件入口：发出实时速度/加速度，并安排静默超时结束判定。
    pub fn on_window_moved(&self, app: &AppHandle, x: i32, y: i32) {
        let Some(payload) = self.record_move_at(x, y, Instant::now()) else {
            return;
        };
        let _ = app.emit(WINDOW_MOTION_EVENT, &payload);
        let token = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(DRAG_IDLE_END_MS));
            let tracker = handle.state::<DragMotionTracker>();
            if tracker.seq.load(Ordering::Relaxed) == token {
                if let Some(done) = tracker.finish_if_idle() {
                    let _ = handle.emit(WINDOW_MOTION_EVENT, &done);
                }
            }
        });
    }
}

use tauri::Manager;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 连续窗口位移产出平滑速度加速度并在静默后收口结束() {
        let tracker = DragMotionTracker::default();
        let t0 = Instant::now();
        // 首次记录仅建立位置基准
        assert!(tracker.record_move_at(100, 200, t0).is_none());

        let m1 = tracker
            .record_move_at(120, 210, t0 + Duration::from_millis(20))
            .unwrap();
        assert!(m1.dragging);
        assert!(!m1.ended);
        assert!(m1.vx > 0.0);
        assert!(m1.vy > 0.0);

        let m2 = tracker
            .record_move_at(160, 230, t0 + Duration::from_millis(40))
            .unwrap();
        assert!(m2.vx > m1.vx);
        assert!(m2.ax > 0.0);

        let end = tracker.finish_if_idle().unwrap();
        assert!(!end.dragging);
        assert!(end.ended);
        assert_eq!(end.x, 160);
        assert_eq!(end.y, 230);
        assert!(tracker.finish_if_idle().is_none());
    }
}
