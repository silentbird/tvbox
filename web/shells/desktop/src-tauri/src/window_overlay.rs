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

#[cfg(target_os = "windows")]
mod imp {
    use super::OverlayRect;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::Once;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{GetStockObject, BLACK_BRUSH};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, SetWindowPos, ShowWindow,
        CS_HREDRAW, CS_VREDRAW, HTTRANSPARENT, HWND_BOTTOM, SWP_HIDEWINDOW, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNA, WM_ERASEBKGND, WM_NCHITTEST, WNDCLASSW, WS_CHILD,
        WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_NOPARENTNOTIFY,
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
            // Let all mouse input pass through to the transparent WebView2 OSD above
            WM_NCHITTEST => HTTRANSPARENT as LRESULT,
            // libmpv owns rendering; avoid GDI background erase flicker
            WM_ERASEBKGND => 1,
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
    }

    impl WindowOverlay {
        pub fn new() -> Self {
            Self {
                parent_hwnd: AtomicIsize::new(0),
                mpv_hwnd: AtomicIsize::new(0),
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

            let hwnd = unsafe {
                let hinstance = GetModuleHandleW(std::ptr::null());
                let child = CreateWindowExW(
                    WS_EX_NOACTIVATE | WS_EX_NOPARENTNOTIFY,
                    class_name.as_ptr(),
                    title.as_ptr(),
                    WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                    0,
                    0,
                    1,
                    1,
                    parent_hwnd as HWND,
                    std::ptr::null_mut(),
                    hinstance,
                    std::ptr::null(),
                );
                if child.is_null() {
                    return Err("CreateWindowExW failed for libmpv child HWND".to_string());
                }
                SetWindowPos(
                    child,
                    HWND_BOTTOM,
                    0,
                    0,
                    1,
                    1,
                    SWP_NOACTIVATE | SWP_HIDEWINDOW,
                );
                child as isize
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

        pub fn set_bounds(&self, rect: &OverlayRect) {
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if h == 0 {
                return;
            }
            let dpr = if rect.dpr.is_finite() && rect.dpr > 0.0 {
                rect.dpr
            } else {
                1.0
            };
            let px = (rect.x * dpr).round() as i32;
            let py = (rect.y * dpr).round() as i32;
            let pw = (rect.width * dpr).round().max(0.0) as i32;
            let ph = (rect.height * dpr).round().max(0.0) as i32;
            let show = rect.visible && pw > 0 && ph > 0;

            unsafe {
                let hwnd = h as HWND;
                let flags = SWP_NOACTIVATE | if show { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW };
                SetWindowPos(hwnd, HWND_BOTTOM, px, py, pw.max(1), ph.max(1), flags);
                ShowWindow(hwnd, if show { SW_SHOWNA } else { SW_HIDE });
            }
        }

        pub fn hide(&self) {
            let h = self.mpv_hwnd.load(Ordering::SeqCst);
            if h == 0 {
                return;
            }
            unsafe {
                ShowWindow(h as HWND, SW_HIDE);
            }
        }

        pub fn destroy(&self) {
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
