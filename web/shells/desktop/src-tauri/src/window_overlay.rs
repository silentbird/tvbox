use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicIsize, Ordering};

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
    let raw_left = (rect.x * dpr).round() as i32;
    let raw_top = (rect.y * dpr).round() as i32;
    let raw_right = ((rect.x + rect.width) * dpr).round() as i32;
    let raw_bottom = ((rect.y + rect.height) * dpr).round() as i32;

    let left = raw_left.clamp(0, client_w);
    let top = raw_top.clamp(0, client_h);
    let right = raw_right.clamp(0, client_w);
    let bottom = raw_bottom.clamp(0, client_h);
    let width = right - left;
    let height = bottom - top;
    if width <= 0 || height <= 0 {
        return None;
    }
    Some((left, top, width, height))
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{compute_clamped_physical_rect, OverlayRect};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::{Mutex, Once};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, GetStockObject, BLACK_BRUSH};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, IsIconic, IsWindowVisible,
        RegisterClassW, SetWindowPos, ShowWindow, CS_HREDRAW, CS_VREDRAW, HTTRANSPARENT,
        SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNA, WM_NCHITTEST,
        WNDCLASSW, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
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
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn ensure_window_class() {
        REGISTER_ONCE.call_once(|| unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name = to_wide(CLASS_NAME);
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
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
        last_rect: Mutex<Option<OverlayRect>>,
    }

    impl WindowOverlay {
        pub fn new() -> Self {
            Self {
                parent_hwnd: AtomicIsize::new(0),
                mpv_hwnd: AtomicIsize::new(0),
                last_rect: Mutex::new(None),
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

        fn apply_bounds(&self, rect: &OverlayRect) {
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
                    ShowWindow(mpv_hwnd, SW_HIDE);
                    return;
                }

                let mut client_rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetClientRect(parent_hwnd, &mut client_rect) == 0 {
                    ShowWindow(mpv_hwnd, SW_HIDE);
                    return;
                }

                let client_w = client_rect.right - client_rect.left;
                let client_h = client_rect.bottom - client_rect.top;
                let Some((left, top, width, height)) =
                    compute_clamped_physical_rect(rect, client_w, client_h)
                else {
                    ShowWindow(mpv_hwnd, SW_HIDE);
                    return;
                };

                let mut origin = POINT { x: left, y: top };
                if ClientToScreen(parent_hwnd, &mut origin) == 0 {
                    return;
                }

                // Place mpv_hwnd immediately behind parent_hwnd in Z-order at the exact screen rect
                SetWindowPos(
                    mpv_hwnd,
                    parent_hwnd,
                    origin.x,
                    origin.y,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                ShowWindow(mpv_hwnd, SW_SHOWNA);
            }
        }

        pub fn set_bounds(&self, rect: &OverlayRect) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = Some(rect.clone());
            }
            self.apply_bounds(rect);
        }

        pub fn sync_to_parent(&self) {
            let snapshot = self.last_rect.lock().ok().and_then(|g| g.clone());
            if let Some(rect) = snapshot {
                self.apply_bounds(&rect);
            }
        }

        /// Temporarily hide the underlay (e.g. while host window is minimized) without clearing
        /// `last_rect`, so restoring the window snaps the video surface straight back.
        pub fn suspend(&self) {
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if h != 0 {
                unsafe {
                    ShowWindow(h as HWND, SW_HIDE);
                }
            }
        }

        pub fn hide(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                if let Some(ref mut r) = *guard {
                    r.visible = false;
                }
            }
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if h != 0 {
                unsafe {
                    ShowWindow(h as HWND, SW_HIDE);
                }
            }
        }

        pub fn destroy(&self) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = None;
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

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::{AtomicIsize, Ordering, OverlayRect};
    use std::sync::Mutex;

    pub struct WindowOverlay {
        wid_val: AtomicIsize,
        last_rect: Mutex<Option<OverlayRect>>,
    }

    impl WindowOverlay {
        pub fn new() -> Self {
            Self {
                wid_val: AtomicIsize::new(0),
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

        pub fn set_bounds(&self, rect: &OverlayRect) {
            if let Ok(mut guard) = self.last_rect.lock() {
                *guard = Some(rect.clone());
            }
        }

        pub fn sync_to_parent(&self) {}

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
    use super::{compute_clamped_physical_rect, OverlayRect};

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
            Some((36, 180, 1200, 675))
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
}
