use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub dpr: f64,
    pub visible: bool,
}

/// Convert logical CSS viewport bounds into physical client-area pixels clamped to
/// `[0, client_w] x [0, client_h]` so the underlay HWND never overflows the host window.
/// Expands by a 2px safety bleed on all sides (within client bounds) so sub-pixel HiDPI
/// rounding between Chromium's CSS `clip-path` and Win32 physical coordinates can never
/// expose a 1-2px transparent slit to desktop windows behind CineBox Desktop.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn compute_clamped_physical_rect(
    rect: &OverlayRect,
    client_w: i32,
    client_h: i32,
) -> Option<(i32, i32, i32, i32)> {
    if !rect.visible || client_w <= 0 || client_h <= 0 {
        return None;
    }
    let dpr = if rect.dpr.is_finite() && rect.dpr > 0.0 {
        rect.dpr
    } else {
        1.0
    };
    const BLEED_PX: i32 = 2;
    let raw_left = (rect.x * dpr).floor() as i32;
    let raw_top = (rect.y * dpr).floor() as i32;
    let raw_right = ((rect.x + rect.width) * dpr).ceil() as i32;
    let raw_bottom = ((rect.y + rect.height) * dpr).ceil() as i32;

    if raw_right <= 0 || raw_bottom <= 0 || raw_left >= client_w || raw_top >= client_h {
        return None;
    }

    let left = (raw_left - BLEED_PX).clamp(0, client_w);
    let top = (raw_top - BLEED_PX).clamp(0, client_h);
    let right = (raw_right + BLEED_PX).clamp(0, client_w);
    let bottom = (raw_bottom + BLEED_PX).clamp(0, client_h);
    let width = right - left;
    let height = bottom - top;
    if width <= 0 || height <= 0 {
        return None;
    }
    Some((left, top, width, height))
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct AppliedOverlayState {
    pub shown: bool,
    pub topmost: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WindowPosPlan {
    pub move_pos: bool,
    pub resize: bool,
    pub set_zorder: bool,
    pub sync_topmost: bool,
    pub show_window: bool,
    pub no_redraw: bool,
}

/// Decide the minimal Win32 `SetWindowPos` operations required so pure window drags never trigger
/// redundant resize, Z-order churn, `ShowWindow`, or GDI redraw flashes on libmpv's DXGI surface.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn plan_window_pos_update(
    prev: AppliedOverlayState,
    next_x: i32,
    next_y: i32,
    next_w: i32,
    next_h: i32,
    next_topmost: bool,
    force_zorder: bool,
) -> Option<WindowPosPlan> {
    let move_pos = !prev.shown || prev.x != next_x || prev.y != next_y;
    let resize = !prev.shown || prev.width != next_w || prev.height != next_h;
    let show_window = !prev.shown;
    let sync_topmost = prev.topmost != next_topmost || (!prev.shown && next_topmost);
    let set_zorder = !prev.shown || force_zorder || sync_topmost;

    if !move_pos && !resize && !show_window && !set_zorder {
        return None;
    }

    // When already visible and size did not change (e.g. window drag or focus Z-order refresh),
    // ask Windows not to invalidate/redraw the HWND client area so libmpv's DXGI swapchain keeps
    // presenting seamlessly without any GDI flash.
    let no_redraw = prev.shown && !resize;

    Some(WindowPosPlan {
        move_pos,
        resize,
        set_zorder,
        sync_topmost,
        show_window,
        no_redraw,
    })
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{
        compute_clamped_physical_rect, plan_window_pos_update, AppliedOverlayState, OverlayRect,
    };
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::{Mutex, Once};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, GetStockObject, BLACK_BRUSH};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, IsIconic, IsWindowVisible,
        RegisterClassW, SetWindowPos, ShowWindow, HTTRANSPARENT, HWND_NOTOPMOST, HWND_TOPMOST,
        SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOMOVE, SWP_NOREDRAW, SWP_NOSIZE,
        SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, WM_ERASEBKGND, WM_NCHITTEST, WNDCLASSW,
        WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    };

    const CLASS_NAME: &str = "CineBoxMpvOverlayHost";
    static REGISTER_ONCE: Once = Once::new();

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    unsafe extern "system" fn mpv_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            // Never intercept mouse input; transparent WebView2 above handles all interactions
            WM_NCHITTEST => HTTRANSPARENT as LRESULT,
            // libmpv owns DXGI presentation; suppress GDI background erases to avoid black flashes
            // while dragging or resizing the host window
            WM_ERASEBKGND => 1,
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn ensure_window_class() {
        REGISTER_ONCE.call_once(|| unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name = to_wide(CLASS_NAME);
            let wc = WNDCLASSW {
                // Omit CS_HREDRAW | CS_VREDRAW so moving/resizing does not force full GDI repaints
                style: 0,
                lpfnWndProc: Some(mpv_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: GetStockObject(BLACK_BRUSH),
                lpszMenuName: std::ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            RegisterClassW(&wc);
        });
    }

    pub struct WindowOverlay {
        parent_hwnd: AtomicIsize,
        mpv_hwnd: AtomicIsize,
        topmost: AtomicBool,
        last_rect: Mutex<Option<OverlayRect>>,
        applied: Mutex<AppliedOverlayState>,
    }

    impl WindowOverlay {
        pub fn new() -> Self {
            Self {
                parent_hwnd: AtomicIsize::new(0),
                mpv_hwnd: AtomicIsize::new(0),
                topmost: AtomicBool::new(false),
                last_rect: Mutex::new(None),
                applied: Mutex::new(AppliedOverlayState::default()),
            }
        }

        pub fn attach_to_parent(&self, parent_hwnd: isize) -> Result<isize, String> {
            if parent_hwnd == 0 {
                return Err("Invalid parent HWND (0)".to_string());
            }
            let existing = self.mpv_hwnd.load(Ordering::SeqCst);
            if existing != 0 {
                return Ok(existing);
            }

            ensure_window_class();
            let class_name = to_wide(CLASS_NAME);
            let title = to_wide("CineBox libmpv Surface");

            // Create an unowned borderless tool window (WS_POPUP + WS_EX_TOOLWINDOW) so Windows DWM
            // composites it strictly ONE Z-layer behind the transparent WebView2 top-level window
            // (SetWindowPos(mpv_hwnd, parent_hwnd, ...)). Unlike WS_CHILD behind WRY_WEBVIEW, this
            // avoids Win32 sibling clipping and allows libmpv's DXGI flip-model swapchain to render
            // smoothly beneath the transparent WebView2 cutout while staying hidden from Taskbar/Alt+Tab.
            let hwnd = unsafe {
                let hinstance = GetModuleHandleW(std::ptr::null());
                let popup = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    class_name.as_ptr(),
                    title.as_ptr(),
                    WS_POPUP | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                    0,
                    0,
                    1,
                    1,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    hinstance,
                    std::ptr::null(),
                );
                if popup.is_null() {
                    return Err("CreateWindowExW failed for libmpv underlay HWND".to_string());
                }
                SetWindowPos(
                    popup,
                    parent_hwnd as HWND,
                    0,
                    0,
                    1,
                    1,
                    SWP_NOACTIVATE | SWP_HIDEWINDOW,
                );
                popup as isize
            };

            self.parent_hwnd.store(parent_hwnd, Ordering::SeqCst);
            self.mpv_hwnd.store(hwnd, Ordering::SeqCst);
            Ok(hwnd)
        }

        pub fn wid(&self) -> Option<i64> {
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if h != 0 {
                Some(h as i64)
            } else {
                None
            }
        }

        fn hide_native(&self) {
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if let Ok(mut applied) = self.applied.lock() {
                if !applied.shown {
                    return;
                }
                applied.shown = false;
            }
            if h != 0 {
                unsafe {
                    ShowWindow(h as HWND, SW_HIDE);
                }
            }
        }

        fn apply_bounds(&self, rect: &OverlayRect, force_zorder: bool) {
            let parent = self.parent_hwnd.load(Ordering::SeqCst);
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if parent == 0 || h == 0 {
                return;
            }
            let parent_hwnd = parent as HWND;
            let mpv_hwnd = h as HWND;

            unsafe {
                if !rect.visible
                    || IsWindowVisible(parent_hwnd) == 0
                    || IsIconic(parent_hwnd) != 0
                {
                    self.hide_native();
                    return;
                }

                let mut client_rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetClientRect(parent_hwnd, &mut client_rect) == 0 {
                    self.hide_native();
                    return;
                }

                let client_w = client_rect.right - client_rect.left;
                let client_h = client_rect.bottom - client_rect.top;
                let Some((left, top, width, height)) =
                    compute_clamped_physical_rect(rect, client_w, client_h)
                else {
                    self.hide_native();
                    return;
                };

                let mut origin = POINT { x: left, y: top };
                if ClientToScreen(parent_hwnd, &mut origin) == 0 {
                    return;
                }

                let prev = self.applied.lock().map(|g| *g).unwrap_or_default();
                let next_topmost = self.topmost.load(Ordering::SeqCst);
                let Some(plan) = plan_window_pos_update(
                    prev,
                    origin.x,
                    origin.y,
                    width,
                    height,
                    next_topmost,
                    force_zorder,
                ) else {
                    return;
                };

                if plan.sync_topmost {
                    SetWindowPos(
                        mpv_hwnd,
                        if next_topmost {
                            HWND_TOPMOST
                        } else {
                            HWND_NOTOPMOST
                        },
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOREDRAW,
                    );
                }

                let mut flags = SWP_NOACTIVATE;
                if !plan.move_pos {
                    flags |= SWP_NOMOVE;
                }
                if !plan.resize {
                    flags |= SWP_NOSIZE;
                } else {
                    flags |= SWP_NOCOPYBITS;
                }
                if !plan.set_zorder {
                    flags |= SWP_NOZORDER;
                }
                if plan.show_window {
                    flags |= SWP_SHOWWINDOW;
                }
                if plan.no_redraw {
                    flags |= SWP_NOREDRAW;
                }

                let insert_after = if plan.set_zorder {
                    parent_hwnd
                } else {
                    std::ptr::null_mut()
                };

                SetWindowPos(
                    mpv_hwnd,
                    insert_after,
                    origin.x,
                    origin.y,
                    width,
                    height,
                    flags,
                );

                if let Ok(mut applied) = self.applied.lock() {
                    *applied = AppliedOverlayState {
                        shown: true,
                        topmost: next_topmost,
                        x: origin.x,
                        y: origin.y,
                        width,
                        height,
                    };
                }
            }
        }

        pub fn set_topmost(&self, topmost: bool) {
            self.topmost.store(topmost, Ordering::SeqCst);
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if h != 0 && !topmost {
                unsafe {
                    SetWindowPos(
                        h as HWND,
                        HWND_NOTOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOREDRAW,
                    );
                }
                if let Ok(mut applied) = self.applied.lock() {
                    applied.topmost = false;
                }
            }
        }

        pub fn set_bounds(&self, rect: &OverlayRect) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = Some(rect.clone());
            }
            self.apply_bounds(rect, false);
        }

        pub fn sync_to_parent(&self, force_zorder: bool) {
            let snapshot = self.last_rect.lock().ok().and_then(|g| g.clone());
            if let Some(rect) = snapshot {
                self.apply_bounds(&rect, force_zorder);
            }
        }

        /// Temporarily hide the underlay (e.g. while host window is minimized) without clearing
        /// `last_rect`, so restoring the window snaps the video surface straight back.
        pub fn suspend(&self) {
            self.hide_native();
        }

        pub fn hide(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                if let Some(ref mut r) = *guard {
                    r.visible = false;
                }
            }
            self.hide_native();
        }

        pub fn destroy(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = None;
            }
            if let Ok(mut applied) = self.applied.lock() {
                *applied = AppliedOverlayState::default();
            }
            let h = self.mpv_hwnd.swap(0, Ordering::SeqCst);
            if h != 0 {
                unsafe {
                    DestroyWindow(h as HWND);
                }
            }
            self.parent_hwnd.store(0, Ordering::SeqCst);
        }
    }

    impl Drop for WindowOverlay {
        fn drop(&mut self) {
            self.destroy();
        }
    }
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone)]
pub struct MacosMpvRenderFns {
    pub create: *const std::os::raw::c_void,
    pub free: *const std::os::raw::c_void,
    pub set_update_callback: *const std::os::raw::c_void,
    pub render: *const std::os::raw::c_void,
    pub update: *const std::os::raw::c_void,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{AtomicBool, AtomicIsize, MacosMpvRenderFns, Ordering, OverlayRect};
    use std::os::raw::c_void;
    use std::sync::Mutex;

    extern "C" {
        fn cinebox_macos_mpv_create_view(parent_ns_view: *mut c_void) -> *mut c_void;
        fn cinebox_macos_mpv_set_bounds(
            mpv_view_ptr: *mut c_void,
            x: f64,
            y: f64,
            width: f64,
            height: f64,
            visible: bool,
        );
        fn cinebox_macos_mpv_hide(mpv_view_ptr: *mut c_void);
        fn cinebox_macos_mpv_set_edr(mpv_view_ptr: *mut c_void, enabled: bool);
        fn cinebox_macos_mpv_attach(
            mpv_view_ptr: *mut c_void,
            mpv_handle: *mut c_void,
            fns: MacosMpvRenderFns,
        );
        fn cinebox_macos_mpv_detach(mpv_view_ptr: *mut c_void);
        fn cinebox_macos_mpv_destroy_view(mpv_view_ptr: *mut c_void);
    }

    pub struct WindowOverlay {
        mpv_view: AtomicIsize,
        topmost: AtomicBool,
        last_rect: Mutex<Option<OverlayRect>>,
    }

    impl WindowOverlay {
        pub fn new() -> Self {
            Self {
                mpv_view: AtomicIsize::new(0),
                topmost: AtomicBool::new(false),
                last_rect: Mutex::new(None),
            }
        }

        pub fn attach_to_parent(&self, parent_ns_view: isize) -> Result<isize, String> {
            if parent_ns_view == 0 {
                return Err("Invalid parent NSView (0)".to_string());
            }
            let existing = self.mpv_view.load(Ordering::SeqCst);
            if existing != 0 {
                return Ok(existing);
            }
            let created = unsafe { cinebox_macos_mpv_create_view(parent_ns_view as *mut c_void) };
            if created.is_null() {
                return Err("Failed to create macOS CineBoxMpvView underlay".to_string());
            }
            let ptr_val = created as isize;
            self.mpv_view.store(ptr_val, Ordering::SeqCst);
            Ok(ptr_val)
        }

        pub fn wid(&self) -> Option<i64> {
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 {
                Some(v as i64)
            } else {
                None
            }
        }

        pub fn attach_mpv_render(&self, mpv_handle: *mut c_void, fns: MacosMpvRenderFns) {
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 && !mpv_handle.is_null() {
                unsafe {
                    cinebox_macos_mpv_attach(v as *mut c_void, mpv_handle, fns);
                }
            }
        }

        pub fn detach_mpv_render(&self) {
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 {
                unsafe {
                    cinebox_macos_mpv_detach(v as *mut c_void);
                }
            }
        }

        pub fn set_edr(&self, enabled: bool) {
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 {
                unsafe {
                    cinebox_macos_mpv_set_edr(v as *mut c_void, enabled);
                }
            }
        }

        pub fn set_topmost(&self, topmost: bool) {
            self.topmost.store(topmost, Ordering::SeqCst);
        }

        pub fn set_bounds(&self, rect: &OverlayRect) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = Some(rect.clone());
            }
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 {
                unsafe {
                    cinebox_macos_mpv_set_bounds(
                        v as *mut c_void,
                        rect.x,
                        rect.y,
                        rect.width,
                        rect.height,
                        rect.visible,
                    );
                }
            }
        }

        pub fn sync_to_parent(&self, _force_zorder: bool) {
            let snapshot = self.last_rect.lock().ok().and_then(|g| g.clone());
            if let Some(rect) = snapshot {
                self.set_bounds(&rect);
            }
        }

        pub fn suspend(&self) {
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 {
                unsafe {
                    cinebox_macos_mpv_hide(v as *mut c_void);
                }
            }
        }

        pub fn hide(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                if let Some(ref mut r) = *guard {
                    r.visible = false;
                }
            }
            let v = self.mpv_view.load(Ordering::SeqCst);
            if v != 0 {
                unsafe {
                    cinebox_macos_mpv_hide(v as *mut c_void);
                }
            }
        }

        pub fn destroy(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = None;
            }
            let v = self.mpv_view.swap(0, Ordering::SeqCst);
            if v != 0 {
                unsafe {
                    cinebox_macos_mpv_destroy_view(v as *mut c_void);
                }
            }
        }
    }

    impl Drop for WindowOverlay {
        fn drop(&mut self) {
            self.destroy();
        }
    }
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
mod imp {
    use super::{AtomicBool, AtomicIsize, Ordering, OverlayRect};
    use std::sync::Mutex;

    pub struct WindowOverlay {
        wid_val: AtomicIsize,
        topmost: AtomicBool,
        last_rect: Mutex<Option<OverlayRect>>,
    }

    impl WindowOverlay {
        pub fn new() -> Self {
            Self {
                wid_val: AtomicIsize::new(0),
                topmost: AtomicBool::new(false),
                last_rect: Mutex::new(None),
            }
        }

        pub fn attach_to_parent(&self, parent_handle: isize) -> Result<isize, String> {
            self.wid_val.store(parent_handle, Ordering::SeqCst);
            Ok(parent_handle)
        }

        pub fn wid(&self) -> Option<i64> {
            let v = self.wid_val.load(Ordering::SeqCst);
            if v != 0 {
                Some(v as i64)
            } else {
                None
            }
        }

        pub fn set_topmost(&self, topmost: bool) {
            self.topmost.store(topmost, Ordering::SeqCst);
        }

        pub fn set_bounds(&self, rect: &OverlayRect) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = Some(rect.clone());
            }
        }

        pub fn sync_to_parent(&self, _force_zorder: bool) {}

        pub fn suspend(&self) {}

        pub fn hide(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                if let Some(ref mut r) = *guard {
                    r.visible = false;
                }
            }
        }

        pub fn destroy(&self) {
            self.wid_val.store(0, Ordering::SeqCst);
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = None;
            }
        }
    }
}

pub use imp::WindowOverlay;

impl Default for WindowOverlay {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        compute_clamped_physical_rect, plan_window_pos_update, AppliedOverlayState, OverlayRect,
        WindowPosPlan,
    };

    #[test]
    fn clamps_hidpi_rect_within_client_bounds() {
        let rect = OverlayRect {
            x: 24.0,
            y: 120.0,
            width: 800.0,
            height: 450.0,
            dpr: 1.5,
            visible: true,
        };
        assert_eq!(
            compute_clamped_physical_rect(&rect, 1920, 1080),
            Some((34, 178, 1204, 679))
        );
    }

    #[test]
    fn clamps_scrolled_and_overflowing_rect() {
        let rect = OverlayRect {
            x: -20.0,
            y: -50.0,
            width: 1400.0,
            height: 900.0,
            dpr: 1.0,
            visible: true,
        };
        assert_eq!(
            compute_clamped_physical_rect(&rect, 1280, 720),
            Some((0, 0, 1280, 720))
        );
    }

    #[test]
    fn returns_none_when_hidden_or_scrolled_completely_offscreen() {
        let hidden = OverlayRect {
            x: 10.0,
            y: 10.0,
            width: 640.0,
            height: 360.0,
            dpr: 1.0,
            visible: false,
        };
        assert_eq!(compute_clamped_physical_rect(&hidden, 1280, 720), None);

        let offscreen = OverlayRect {
            x: 10.0,
            y: -400.0,
            width: 640.0,
            height: 360.0,
            dpr: 1.0,
            visible: true,
        };
        assert_eq!(compute_clamped_physical_rect(&offscreen, 1280, 720), None);
    }

    #[test]
    fn pure_drag_move_skips_resize_zorder_and_redraw() {
        let prev = AppliedOverlayState {
            shown: true,
            topmost: false,
            x: 100,
            y: 200,
            width: 1280,
            height: 720,
        };
        assert_eq!(
            plan_window_pos_update(prev, 115, 210, 1280, 720, false, false),
            Some(WindowPosPlan {
                move_pos: true,
                resize: false,
                set_zorder: false,
                sync_topmost: false,
                show_window: false,
                no_redraw: true,
            })
        );
        // Identical geometry without focus change is a complete no-op
        assert_eq!(
            plan_window_pos_update(prev, 100, 200, 1280, 720, false, false),
            None
        );
        // Focus gain refreshes Z-order without moving, resizing, or redrawing
        assert_eq!(
            plan_window_pos_update(prev, 100, 200, 1280, 720, false, true),
            Some(WindowPosPlan {
                move_pos: false,
                resize: false,
                set_zorder: true,
                sync_topmost: false,
                show_window: false,
                no_redraw: true,
            })
        );
        // Switching to topmost (mini-window) promotes band and refreshes Z-order
        assert_eq!(
            plan_window_pos_update(prev, 100, 200, 1280, 720, true, false),
            Some(WindowPosPlan {
                move_pos: false,
                resize: false,
                set_zorder: true,
                sync_topmost: true,
                show_window: false,
                no_redraw: true,
            })
        );
    }
}
