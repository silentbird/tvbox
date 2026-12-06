use crate::window_overlay::WindowOverlay;
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use tauri::{
    AppHandle, LogicalSize, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow,
};
use tauri_runtime::ResizeDirection;

pub const NORMAL_MIN_WIDTH: f64 = 960.0;
pub const NORMAL_MIN_HEIGHT: f64 = 600.0;
pub const NORMAL_DEFAULT_WIDTH: f64 = 1280.0;
pub const NORMAL_DEFAULT_HEIGHT: f64 = 800.0;

pub const MINI_MIN_WIDTH: f64 = 280.0;
pub const MINI_MIN_HEIGHT: f64 = 160.0;
pub const MINI_DEFAULT_WIDTH: f64 = 520.0;
pub const MINI_DEFAULT_HEIGHT: f64 = 293.0;
pub const MINI_MAX_WIDTH: f64 = 960.0;
pub const MINI_MAX_HEIGHT: f64 = 640.0;
const MINI_MARGIN_LOGICAL: f64 = 24.0;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniModeOpts {
    pub enabled: bool,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WorkAreaRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy)]
struct SavedNormalWindow {
    was_maximized: bool,
    was_fullscreen: bool,
    outer_position: Option<(i32, i32)>,
    inner_size: Option<(u32, u32)>,
}

#[derive(Debug, Default)]
struct MiniWindowInner {
    active: bool,
    always_on_top: bool,
    saved_normal: Option<SavedNormalWindow>,
    last_mini_position: Option<(i32, i32)>,
    last_mini_size: Option<(f64, f64)>,
}

pub struct MiniWindowController {
    inner: Mutex<MiniWindowInner>,
}

impl Default for MiniWindowController {
    fn default() -> Self {
        Self::new()
    }
}

/// Clamp requested logical mini-window size into safe bounds while preserving aspect ratio
/// if the requested dimensions exceed the monitor work area.
pub(crate) fn resolve_mini_logical_size(
    req_width: Option<f64>,
    req_height: Option<f64>,
    last_size: Option<(f64, f64)>,
    work_area: Option<WorkAreaRect>,
    scale_factor: f64,
) -> (f64, f64) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };

    let base_w = req_width
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(MINI_DEFAULT_WIDTH);
    let base_h = req_height
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(MINI_DEFAULT_HEIGHT);

    // If user previously resized the mini-window with matching orientation, reuse their size.
    let (mut w, mut h) = match last_size {
        Some((lw, lh))
            if lw.is_finite()
                && lh.is_finite()
                && lw >= MINI_MIN_WIDTH
                && lh >= MINI_MIN_HEIGHT
                && (lw >= lh) == (base_w >= base_h) =>
        {
            (lw, lh)
        }
        _ => (base_w, base_h),
    };

    w = w.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH);
    h = h.clamp(MINI_MIN_HEIGHT, MINI_MAX_HEIGHT);

    if let Some(area) = work_area {
        let max_w = ((area.width as f64 / scale) - MINI_MARGIN_LOGICAL * 2.0).max(MINI_MIN_WIDTH);
        let max_h = ((area.height as f64 / scale) - MINI_MARGIN_LOGICAL * 2.0).max(MINI_MIN_HEIGHT);
        if w > max_w || h > max_h {
            let ratio = (max_w / w).min(max_h / h).min(1.0);
            w = (w * ratio).round().clamp(MINI_MIN_WIDTH, max_w);
            h = (h * ratio).round().clamp(MINI_MIN_HEIGHT, max_h);
        }
    }

    (w.round(), h.round())
}

/// Compute target physical `(x, y)` for the mini-window inside the monitor work area.
/// Reuses `last_pos` (clamped inside `work_area`) when available; otherwise snaps bottom-right.
pub(crate) fn resolve_mini_physical_position(
    phys_w: i32,
    phys_h: i32,
    last_pos: Option<(i32, i32)>,
    work_area: WorkAreaRect,
    scale_factor: f64,
) -> (i32, i32) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let margin = (MINI_MARGIN_LOGICAL * scale).round() as i32;
    let min_x = work_area.x;
    let min_y = work_area.y;
    let max_x = (work_area.x + work_area.width - phys_w).max(min_x);
    let max_y = (work_area.y + work_area.height - phys_h).max(min_y);

    if let Some((lx, ly)) = last_pos {
        return (lx.clamp(min_x, max_x), ly.clamp(min_y, max_y));
    }

    let default_x = (work_area.x + work_area.width - phys_w - margin).clamp(min_x, max_x);
    let default_y = (work_area.y + work_area.height - phys_h - margin).clamp(min_y, max_y);
    (default_x, default_y)
}

pub fn parse_resize_direction(direction: &str) -> Result<ResizeDirection, String> {
    match direction.trim().to_ascii_lowercase().as_str() {
        "n" | "north" | "top" => Ok(ResizeDirection::North),
        "s" | "south" | "bottom" => Ok(ResizeDirection::South),
        "e" | "east" | "right" => Ok(ResizeDirection::East),
        "w" | "west" | "left" => Ok(ResizeDirection::West),
        "ne" | "northeast" | "top-right" | "topright" => Ok(ResizeDirection::NorthEast),
        "nw" | "northwest" | "top-left" | "topleft" => Ok(ResizeDirection::NorthWest),
        "se" | "southeast" | "bottom-right" | "bottomright" => Ok(ResizeDirection::SouthEast),
        "sw" | "southwest" | "bottom-left" | "bottomleft" => Ok(ResizeDirection::SouthWest),
        other => Err(format!("Unsupported resize direction: {other}")),
    }
}

fn current_work_area(win: &WebviewWindow) -> Option<WorkAreaRect> {
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    Some(WorkAreaRect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width as i32,
        height: area.size.height as i32,
    })
}

fn sync_overlay_topmost_on_ui_thread(
    app: &AppHandle,
    overlay: &Arc<WindowOverlay>,
    topmost: bool,
) {
    let overlay = Arc::clone(overlay);
    let _ = app.run_on_main_thread(move || {
        overlay.set_topmost(topmost);
        overlay.sync_to_parent(true);
    });
}

impl MiniWindowController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(MiniWindowInner::default()),
        }
    }

    pub fn is_active(&self) -> bool {
        self.inner.lock().map(|g| g.active).unwrap_or(false)
    }

    pub fn set_mini_mode(
        &self,
        app: &AppHandle,
        win: &WebviewWindow,
        overlay: &Arc<WindowOverlay>,
        opts: &MiniModeOpts,
    ) -> Result<bool, String> {
        if opts.enabled {
            self.enter(app, win, overlay, opts.width, opts.height)?;
            Ok(true)
        } else {
            self.exit(app, win, overlay)?;
            Ok(false)
        }
    }

    pub fn exit_if_active(
        &self,
        app: &AppHandle,
        win: &WebviewWindow,
        overlay: &Arc<WindowOverlay>,
    ) {
        if self.is_active() {
            let _ = self.exit(app, win, overlay);
        }
    }

    pub fn set_always_on_top(
        &self,
        app: &AppHandle,
        win: &WebviewWindow,
        overlay: &Arc<WindowOverlay>,
        always_on_top: bool,
    ) -> Result<bool, String> {
        win.set_always_on_top(always_on_top)
            .map_err(|e| format!("设置窗口置顶失败: {e}"))?;
        sync_overlay_topmost_on_ui_thread(app, overlay, always_on_top);
        if let Ok(mut guard) = self.inner.lock() {
            guard.always_on_top = always_on_top;
        }
        Ok(always_on_top)
    }

    fn enter(
        &self,
        app: &AppHandle,
        win: &WebviewWindow,
        overlay: &Arc<WindowOverlay>,
        req_width: Option<f64>,
        req_height: Option<f64>,
    ) -> Result<(), String> {
        let (already_active, last_size, last_pos) = {
            let guard = self.inner.lock().map_err(|e| e.to_string())?;
            (guard.active, guard.last_mini_size, guard.last_mini_position)
        };

        let scale = win.scale_factor().unwrap_or(1.0);
        let work_area = current_work_area(win);
        let (target_w, target_h) =
            resolve_mini_logical_size(req_width, req_height, last_size, work_area, scale);

        if already_active {
            let _ = win.set_decorations(false);
            let _ = win.set_always_on_top(true);
            sync_overlay_topmost_on_ui_thread(app, overlay, true);
            if let Ok(mut guard) = self.inner.lock() {
                guard.always_on_top = true;
            }
            return Ok(());
        }

        let was_fullscreen = win.is_fullscreen().unwrap_or(false);
        let was_maximized = win.is_maximized().unwrap_or(false);
        let saved_outer_pos = if !was_maximized && !was_fullscreen {
            win.outer_position().ok().map(|p| (p.x, p.y))
        } else {
            None
        };
        let saved_inner_size = if !was_maximized && !was_fullscreen {
            win.inner_size().ok().map(|s| (s.width, s.height))
        } else {
            None
        };

        if was_fullscreen {
            let _ = win.set_fullscreen(false);
        }
        if was_maximized {
            let _ = win.unmaximize();
        }

        win.set_min_size(Some(Size::Logical(LogicalSize::new(
            MINI_MIN_WIDTH,
            MINI_MIN_HEIGHT,
        ))))
        .map_err(|e| format!("调整小窗最小尺寸失败: {e}"))?;

        win.set_decorations(false)
            .map_err(|e| format!("切换无边框小窗失败: {e}"))?;

        win.set_size(Size::Logical(LogicalSize::new(target_w, target_h)))
            .map_err(|e| format!("设置小窗尺寸失败: {e}"))?;

        if let Some(area) = work_area {
            let phys_w = (target_w * scale).round() as i32;
            let phys_h = (target_h * scale).round() as i32;
            let (px, py) = resolve_mini_physical_position(phys_w, phys_h, last_pos, area, scale);
            let _ = win.set_position(Position::Physical(PhysicalPosition::new(px, py)));
        }

        win.set_always_on_top(true)
            .map_err(|e| format!("开启小窗置顶失败: {e}"))?;

        sync_overlay_topmost_on_ui_thread(app, overlay, true);

        if let Ok(mut guard) = self.inner.lock() {
            guard.active = true;
            guard.always_on_top = true;
            guard.saved_normal = Some(SavedNormalWindow {
                was_maximized,
                was_fullscreen,
                outer_position: saved_outer_pos,
                inner_size: saved_inner_size,
            });
        }

        Ok(())
    }

    fn exit(
        &self,
        app: &AppHandle,
        win: &WebviewWindow,
        overlay: &Arc<WindowOverlay>,
    ) -> Result<(), String> {
        let saved = {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if !guard.active {
                drop(guard);
                sync_overlay_topmost_on_ui_thread(app, overlay, false);
                let _ = win.set_always_on_top(false);
                let _ = win.set_decorations(true);
                return Ok(());
            }

            let scale = win.scale_factor().unwrap_or(1.0);
            if let Ok(pos) = win.outer_position() {
                guard.last_mini_position = Some((pos.x, pos.y));
            }
            if let Ok(size) = win.inner_size() {
                if scale > 0.0 && size.width > 0 && size.height > 0 {
                    guard.last_mini_size =
                        Some((size.width as f64 / scale, size.height as f64 / scale));
                }
            }

            guard.active = false;
            guard.always_on_top = false;
            guard.saved_normal.take()
        };

        let _ = win.set_always_on_top(false);
        let _ = win.set_decorations(true);
        let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(
            NORMAL_MIN_WIDTH,
            NORMAL_MIN_HEIGHT,
        ))));

        if let Some(saved) = saved {
            if saved.was_maximized {
                let _ = win.set_size(Size::Logical(LogicalSize::new(
                    NORMAL_DEFAULT_WIDTH,
                    NORMAL_DEFAULT_HEIGHT,
                )));
                let _ = win.maximize();
            } else {
                if let Some((w, h)) = saved.inner_size {
                    let _ = win.set_size(Size::Physical(PhysicalSize::new(w, h)));
                } else {
                    let _ = win.set_size(Size::Logical(LogicalSize::new(
                        NORMAL_DEFAULT_WIDTH,
                        NORMAL_DEFAULT_HEIGHT,
                    )));
                }
                if let Some((x, y)) = saved.outer_position {
                    let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
                }
            }
            if saved.was_fullscreen {
                let _ = win.set_fullscreen(true);
            }
        } else {
            let _ = win.set_size(Size::Logical(LogicalSize::new(
                NORMAL_DEFAULT_WIDTH,
                NORMAL_DEFAULT_HEIGHT,
            )));
            let _ = win.center();
        }

        sync_overlay_topmost_on_ui_thread(app, overlay, false);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        parse_resize_direction, resolve_mini_logical_size, resolve_mini_physical_position,
        WorkAreaRect, MINI_DEFAULT_HEIGHT, MINI_DEFAULT_WIDTH, MINI_MIN_HEIGHT, MINI_MIN_WIDTH,
    };
    use tauri_runtime::ResizeDirection;

    #[test]
    fn resolves_default_and_remembered_mini_size() {
        let area = WorkAreaRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        assert_eq!(
            resolve_mini_logical_size(None, None, None, Some(area), 1.0),
            (MINI_DEFAULT_WIDTH, MINI_DEFAULT_HEIGHT)
        );
        // Same landscape orientation reuses user's preferred resized dimensions
        assert_eq!(
            resolve_mini_logical_size(Some(520.0), Some(293.0), Some((640.0, 360.0)), Some(area), 1.0),
            (640.0, 360.0)
        );
        // Portrait stream ignores previous landscape mini size
        assert_eq!(
            resolve_mini_logical_size(Some(320.0), Some(460.0), Some((640.0, 360.0)), Some(area), 1.0),
            (320.0, 460.0)
        );
        // Very small requests clamp to safe minimums
        assert_eq!(
            resolve_mini_logical_size(Some(100.0), Some(80.0), None, Some(area), 1.0),
            (MINI_MIN_WIDTH, MINI_MIN_HEIGHT)
        );
    }

    #[test]
    fn snaps_default_position_bottom_right_and_clamps_saved_position() {
        let area = WorkAreaRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        // 1.5x HiDPI: margin = 36px
        assert_eq!(
            resolve_mini_physical_position(780, 440, None, area, 1.5),
            (1920 - 780 - 36, 1040 - 440 - 36)
        );
        // Saved position outside disconnected monitor clamps safely back into work area
        assert_eq!(
            resolve_mini_physical_position(520, 293, Some((3200, 1800)), area, 1.0),
            (1920 - 520, 1040 - 293)
        );
        assert_eq!(
            resolve_mini_physical_position(520, 293, Some((-200, -100)), area, 1.0),
            (0, 0)
        );
    }

    #[test]
    fn parses_all_eight_resize_directions() {
        assert!(matches!(parse_resize_direction("North"), Ok(ResizeDirection::North)));
        assert!(matches!(parse_resize_direction("south"), Ok(ResizeDirection::South)));
        assert!(matches!(parse_resize_direction("East"), Ok(ResizeDirection::East)));
        assert!(matches!(parse_resize_direction("West"), Ok(ResizeDirection::West)));
        assert!(matches!(parse_resize_direction("NorthEast"), Ok(ResizeDirection::NorthEast)));
        assert!(matches!(parse_resize_direction("NorthWest"), Ok(ResizeDirection::NorthWest)));
        assert!(matches!(parse_resize_direction("SouthEast"), Ok(ResizeDirection::SouthEast)));
        assert!(matches!(parse_resize_direction("SouthWest"), Ok(ResizeDirection::SouthWest)));
        assert!(parse_resize_direction("invalid").is_err());
    }
}
