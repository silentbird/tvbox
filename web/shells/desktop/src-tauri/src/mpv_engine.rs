use crate::server_config::MpvSettings;
#[cfg(target_os = "macos")]
use crate::window_overlay::{MacosMpvRenderFns, WindowOverlay};
use libloading::{Library, Symbol};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_double, c_int, c_void};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const MPV_FORMAT_NONE: c_int = 0;
const MPV_FORMAT_STRING: c_int = 1;
const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_INT64: c_int = 4;
const MPV_FORMAT_DOUBLE: c_int = 5;
const MPV_FORMAT_NODE: c_int = 6;
const MPV_FORMAT_NODE_ARRAY: c_int = 7;

const MPV_EVENT_NONE: c_int = 0;
const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_START_FILE: c_int = 6;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_FILE_LOADED: c_int = 8;
const MPV_EVENT_PLAYBACK_RESTART: c_int = 21;
const MPV_EVENT_PROPERTY_CHANGE: c_int = 22;

const MPV_END_FILE_REASON_EOF: c_int = 0;
const MPV_END_FILE_REASON_ERROR: c_int = 4;

const OBS_TIME_POS: u64 = 1;
const OBS_DURATION: u64 = 2;
const OBS_CACHE_TIME: u64 = 3;
const OBS_PAUSE: u64 = 4;
const OBS_PAUSED_FOR_CACHE: u64 = 5;
const OBS_TRACK_LIST: u64 = 6;
const OBS_VIDEO_W: u64 = 7;
const OBS_VIDEO_CODEC: u64 = 8;
const OBS_AUDIO_CODEC: u64 = 9;

#[repr(C)]
#[derive(Copy, Clone)]
union MpvNodeUnion {
    string: *const c_char,
    flag: c_int,
    int64: i64,
    double_: c_double,
    list: *mut MpvNodeList,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct MpvNode {
    u: MpvNodeUnion,
    format: c_int,
}

#[repr(C)]
struct MpvNodeList {
    num: c_int,
    values: *mut MpvNode,
    keys: *mut *const c_char,
}

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
    playlist_entry_id: i64,
    playlist_insert_id: i64,
    playlist_insert_num_entries: c_int,
}

type FnMpvClientApiVersion = unsafe extern "C" fn() -> u64;
type FnMpvCreate = unsafe extern "C" fn() -> *mut c_void;
type FnMpvInitialize = unsafe extern "C" fn(*mut c_void) -> c_int;
type FnMpvTerminateDestroy = unsafe extern "C" fn(*mut c_void);
type FnMpvSetOptionString =
    unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnMpvSetPropertyString =
    unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnMpvSetProperty =
    unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvGetProperty =
    unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvGetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char;
type FnMpvFree = unsafe extern "C" fn(*mut c_void);
type FnMpvCommand = unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int;
type FnMpvObserveProperty =
    unsafe extern "C" fn(*mut c_void, u64, *const c_char, c_int) -> c_int;
type FnMpvWaitEvent = unsafe extern "C" fn(*mut c_void, c_double) -> *mut MpvEvent;
type FnMpvWakeup = unsafe extern "C" fn(*mut c_void);
type FnMpvErrorString = unsafe extern "C" fn(c_int) -> *const c_char;

struct MpvFfi {
    _lib: Library,
    loaded_path: String,
    api_version: String,
    create: FnMpvCreate,
    initialize: FnMpvInitialize,
    terminate_destroy: FnMpvTerminateDestroy,
    set_option_string: FnMpvSetOptionString,
    set_property_string: FnMpvSetPropertyString,
    set_property: FnMpvSetProperty,
    get_property: FnMpvGetProperty,
    get_property_string: FnMpvGetPropertyString,
    free: FnMpvFree,
    command: FnMpvCommand,
    observe_property: FnMpvObserveProperty,
    wait_event: FnMpvWaitEvent,
    wakeup: FnMpvWakeup,
    error_string: FnMpvErrorString,
    #[cfg(target_os = "macos")]
    render_fns: Option<MacosMpvRenderFns>,
}

unsafe impl Send for MpvFfi {}
unsafe impl Sync for MpvFfi {}

impl MpvFfi {
    fn load(search_dirs: &[PathBuf]) -> Result<Arc<Self>, String> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(env_path) = std::env::var("CINEBOX_LIBMPV_PATH") {
            let trimmed = env_path.trim();
            if !trimmed.is_empty() {
                candidates.push(PathBuf::from(trimmed));
            }
        }

        #[cfg(target_os = "windows")]
        let lib_names = ["libmpv-2.dll", "mpv-2.dll", "mpv-1.dll"];
        #[cfg(target_os = "macos")]
        let lib_names = ["libmpv.2.dylib", "libmpv.dylib"];
        #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
        let lib_names = ["libmpv.so.2", "libmpv.so"];

        for dir in search_dirs {
            for name in lib_names {
                candidates.push(dir.join(name));
                candidates.push(dir.join("resources").join(name));
            }
        }
        // Fallback to OS dynamic library search path
        for name in lib_names {
            candidates.push(PathBuf::from(name));
        }

        let mut last_err = String::new();
        for cand in candidates {
            let lib_res = unsafe { Library::new(&cand) };
            match lib_res {
                Ok(lib) => {
                    return unsafe { Self::from_library(lib, cand.display().to_string()) };
                }
                Err(e) => {
                    last_err = format!("{}: {}", cand.display(), e);
                }
            }
        }

        #[cfg(target_os = "windows")]
        let missing_hint = "未找到 libmpv-2.dll（请确认已随安装包释放或置于 resources/libmpv-2.dll）";
        #[cfg(target_os = "macos")]
        let missing_hint = "未找到 libmpv.2.dylib（请使用完整 .dmg 安装包或执行 brew install mpv）";
        #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
        let missing_hint = "未找到 libmpv.so.2（请安装 libmpv 共享库）";

        Err(format!("{}。最后错误: {}", missing_hint, last_err))
    }

    unsafe fn from_library(lib: Library, loaded_path: String) -> Result<Arc<Self>, String> {
        let api_version = lib
            .get::<FnMpvClientApiVersion>(b"mpv_client_api_version\0")
            .map(|f| {
                let v = f();
                format!("{}.{}", v >> 16, v & 0xFFFF)
            })
            .unwrap_or_else(|_| "2.x".to_string());

        macro_rules! load_sym {
            ($name:literal, $ty:ty) => {{
                let sym: Symbol<$ty> = lib
                    .get($name)
                    .map_err(|e| format!("libmpv 缺少符号 {:?}: {}", $name, e))?;
                *sym
            }};
        }

        let create = load_sym!(b"mpv_create\0", FnMpvCreate);
        let initialize = load_sym!(b"mpv_initialize\0", FnMpvInitialize);
        let terminate_destroy = load_sym!(b"mpv_terminate_destroy\0", FnMpvTerminateDestroy);
        let set_option_string = load_sym!(b"mpv_set_option_string\0", FnMpvSetOptionString);
        let set_property_string = load_sym!(b"mpv_set_property_string\0", FnMpvSetPropertyString);
        let set_property = load_sym!(b"mpv_set_property\0", FnMpvSetProperty);
        let get_property = load_sym!(b"mpv_get_property\0", FnMpvGetProperty);
        let get_property_string = load_sym!(b"mpv_get_property_string\0", FnMpvGetPropertyString);
        let free = load_sym!(b"mpv_free\0", FnMpvFree);
        let command = load_sym!(b"mpv_command\0", FnMpvCommand);
        let observe_property = load_sym!(b"mpv_observe_property\0", FnMpvObserveProperty);
        let wait_event = load_sym!(b"mpv_wait_event\0", FnMpvWaitEvent);
        let wakeup = load_sym!(b"mpv_wakeup\0", FnMpvWakeup);
        let error_string = load_sym!(b"mpv_error_string\0", FnMpvErrorString);

        #[cfg(target_os = "macos")]
        let render_fns = {
            let create_ptr = lib
                .get::<*const c_void>(b"mpv_render_context_create\0")
                .ok()
                .map(|s| unsafe { *s.into_raw() });
            let free_ptr = lib
                .get::<*const c_void>(b"mpv_render_context_free\0")
                .ok()
                .map(|s| unsafe { *s.into_raw() });
            let set_cb_ptr = lib
                .get::<*const c_void>(b"mpv_render_context_set_update_callback\0")
                .ok()
                .map(|s| unsafe { *s.into_raw() });
            let render_ptr = lib
                .get::<*const c_void>(b"mpv_render_context_render\0")
                .ok()
                .map(|s| unsafe { *s.into_raw() });
            let update_ptr = lib
                .get::<*const c_void>(b"mpv_render_context_update\0")
                .ok()
                .map(|s| unsafe { *s.into_raw() });
            match (create_ptr, free_ptr, set_cb_ptr, render_ptr) {
                (Some(c), Some(f), Some(cb), Some(r)) => Some(MacosMpvRenderFns {
                    create: c,
                    free: f,
                    set_update_callback: cb,
                    render: r,
                    update: update_ptr.unwrap_or(std::ptr::null()),
                }),
                _ => None,
            }
        };

        Ok(Arc::new(Self {
            _lib: lib,
            loaded_path,
            api_version,
            create,
            initialize,
            terminate_destroy,
            set_option_string,
            set_property_string,
            set_property,
            get_property,
            get_property_string,
            free,
            command,
            observe_property,
            wait_event,
            wakeup,
            error_string,
            #[cfg(target_os = "macos")]
            render_fns,
        }))
    }

    fn err_text(&self, code: c_int) -> String {
        unsafe {
            let ptr = (self.error_string)(code);
            if ptr.is_null() {
                format!("mpv error {}", code)
            } else {
                CStr::from_ptr(ptr).to_string_lossy().into_owned()
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvSubTrackInput {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvLoadOpts {
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub start_sec: Option<f64>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub subs: Vec<MpvSubTrackInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvBridgeEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvEngineStatus {
    pub available: bool,
    pub initialized: bool,
    pub api_version: Option<String>,
    pub library_path: Option<String>,
    pub error: Option<String>,
}

pub type EventSink = Arc<dyn Fn(MpvBridgeEvent) + Send + Sync + 'static>;

struct RawMpvHandle(*mut c_void);
unsafe impl Send for RawMpvHandle {}
unsafe impl Sync for RawMpvHandle {}

struct RunningInstance {
    ffi: Arc<MpvFfi>,
    handle: Arc<RawMpvHandle>,
    shutdown: Arc<AtomicBool>,
    pending_subs: Arc<Mutex<Vec<MpvSubTrackInput>>>,
    _event_thread: JoinHandle<()>,
    #[cfg(target_os = "macos")]
    macos_overlay: Option<Arc<WindowOverlay>>,
}

impl RunningInstance {
    fn set_option(&self, key: &str, val: &str) -> Result<(), String> {
        set_option_raw(&self.ffi, self.handle.0, key, val)
    }

    fn set_property_str(&self, key: &str, val: &str) -> Result<(), String> {
        let c_key = CString::new(key).map_err(|e| e.to_string())?;
        let c_val = CString::new(val).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.ffi.set_property_string)(self.handle.0, c_key.as_ptr(), c_val.as_ptr()) };
        if rc < 0 {
            Err(format!("mpv set_property {} failed: {}", key, self.ffi.err_text(rc)))
        } else {
            Ok(())
        }
    }

    fn set_property_flag(&self, key: &str, val: bool) -> Result<(), String> {
        let c_key = CString::new(key).map_err(|e| e.to_string())?;
        let mut flag: c_int = if val { 1 } else { 0 };
        let rc = unsafe {
            (self.ffi.set_property)(
                self.handle.0,
                c_key.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut flag as *mut c_int).cast::<c_void>(),
            )
        };
        if rc < 0 {
            Err(format!("mpv set_property {} failed: {}", key, self.ffi.err_text(rc)))
        } else {
            Ok(())
        }
    }

    fn set_property_f64(&self, key: &str, val: f64) -> Result<(), String> {
        let c_key = CString::new(key).map_err(|e| e.to_string())?;
        let mut d: c_double = val;
        let rc = unsafe {
            (self.ffi.set_property)(
                self.handle.0,
                c_key.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut d as *mut c_double).cast::<c_void>(),
            )
        };
        if rc < 0 {
            Err(format!("mpv set_property {} failed: {}", key, self.ffi.err_text(rc)))
        } else {
            Ok(())
        }
    }

    fn set_property_string_list(&self, key: &str, values: &[String]) -> Result<(), String> {
        let c_key = CString::new(key).map_err(|e| e.to_string())?;
        let c_vals: Vec<CString> = values
            .iter()
            .filter_map(|s| CString::new(s.as_str()).ok())
            .collect();
        let mut nodes: Vec<MpvNode> = c_vals
            .iter()
            .map(|cs| MpvNode {
                u: MpvNodeUnion { string: cs.as_ptr() },
                format: MPV_FORMAT_STRING,
            })
            .collect();
        let mut list = MpvNodeList {
            num: nodes.len() as c_int,
            values: if nodes.is_empty() {
                std::ptr::null_mut()
            } else {
                nodes.as_mut_ptr()
            },
            keys: std::ptr::null_mut(),
        };
        let mut root = MpvNode {
            u: MpvNodeUnion { list: &mut list },
            format: MPV_FORMAT_NODE_ARRAY,
        };
        let rc = unsafe {
            (self.ffi.set_property)(
                self.handle.0,
                c_key.as_ptr(),
                MPV_FORMAT_NODE,
                (&mut root as *mut MpvNode).cast::<c_void>(),
            )
        };
        if rc < 0 {
            Err(format!("mpv set_property {} failed: {}", key, self.ffi.err_text(rc)))
        } else {
            Ok(())
        }
    }

    fn command(&self, args: &[&str]) -> Result<(), String> {
        command_raw(&self.ffi, self.handle.0, args)
    }

    fn apply_runtime_settings(&self, settings: &MpvSettings) {
        let _ = self.set_property_str("hwdec", &settings.hwdec);
        let _ = self.set_property_str(
            "target-colorspace-hint",
            if settings.hdr_passthrough { "yes" } else { "no" },
        );
        let _ = self.set_property_str(
            "audio-spdif",
            if settings.audio_passthrough {
                "ac3,eac3,dts-hd,truehd"
            } else {
                ""
            },
        );
        let _ = self.set_property_str("deband", if settings.deband { "yes" } else { "no" });
        let cache_str = format!("{}MiB", settings.cache_mb.clamp(64, 1024));
        let _ = self.set_property_str("demuxer-max-bytes", &cache_str);
        match settings.shader_preset.as_str() {
            "anime4k-hq" => {
                let _ = self.set_property_str("scale", "ewa_lanczos4sharpest");
                let _ = self.set_property_str("deband", "yes");
            }
            "anime4k-fast" => {
                let _ = self.set_property_str("scale", "ewa_lanczossharp");
            }
            _ => {
                let _ = self.set_property_str("scale", "ewa_lanczossharp");
            }
        }
    }
}

impl Drop for RunningInstance {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        #[cfg(target_os = "macos")]
        if let Some(ref ov) = self.macos_overlay {
            ov.detach_mpv_render();
        }
        unsafe {
            (self.ffi.wakeup)(self.handle.0);
            (self.ffi.terminate_destroy)(self.handle.0);
        }
    }
}

fn set_option_raw(ffi: &MpvFfi, handle: *mut c_void, key: &str, val: &str) -> Result<(), String> {
    let c_key = CString::new(key).map_err(|e| e.to_string())?;
    let c_val = CString::new(val).map_err(|e| e.to_string())?;
    let rc = unsafe { (ffi.set_option_string)(handle, c_key.as_ptr(), c_val.as_ptr()) };
    if rc < 0 {
        Err(format!("mpv option {}={} failed: {}", key, val, ffi.err_text(rc)))
    } else {
        Ok(())
    }
}

fn command_raw(ffi: &MpvFfi, handle: *mut c_void, args: &[&str]) -> Result<(), String> {
    let c_args: Vec<CString> = args
        .iter()
        .map(|a| CString::new(*a).map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let mut ptrs: Vec<*const c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    let rc = unsafe { (ffi.command)(handle, ptrs.as_ptr()) };
    if rc < 0 {
        Err(format!("mpv command {:?} failed: {}", args, ffi.err_text(rc)))
    } else {
        Ok(())
    }
}

fn get_prop_string(ffi: &MpvFfi, handle: *mut c_void, key: &str) -> Option<String> {
    let c_key = CString::new(key).ok()?;
    unsafe {
        let ptr = (ffi.get_property_string)(handle, c_key.as_ptr());
        if ptr.is_null() {
            return None;
        }
        let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
        (ffi.free)(ptr.cast::<c_void>());
        Some(s)
    }
}

fn get_prop_f64(ffi: &MpvFfi, handle: *mut c_void, key: &str) -> Option<f64> {
    let c_key = CString::new(key).ok()?;
    let mut out: c_double = 0.0;
    let rc = unsafe {
        (ffi.get_property)(
            handle,
            c_key.as_ptr(),
            MPV_FORMAT_DOUBLE,
            (&mut out as *mut c_double).cast::<c_void>(),
        )
    };
    if rc >= 0 && out.is_finite() {
        Some(out)
    } else {
        None
    }
}

fn get_prop_i64(ffi: &MpvFfi, handle: *mut c_void, key: &str) -> Option<i64> {
    let c_key = CString::new(key).ok()?;
    let mut out: i64 = 0;
    let rc = unsafe {
        (ffi.get_property)(
            handle,
            c_key.as_ptr(),
            MPV_FORMAT_INT64,
            (&mut out as *mut i64).cast::<c_void>(),
        )
    };
    if rc >= 0 {
        Some(out)
    } else {
        None
    }
}

fn get_prop_flag(ffi: &MpvFfi, handle: *mut c_void, key: &str) -> Option<bool> {
    let c_key = CString::new(key).ok()?;
    let mut out: c_int = 0;
    let rc = unsafe {
        (ffi.get_property)(
            handle,
            c_key.as_ptr(),
            MPV_FORMAT_FLAG,
            (&mut out as *mut c_int).cast::<c_void>(),
        )
    };
    if rc >= 0 {
        Some(out != 0)
    } else {
        None
    }
}

fn collect_runtime_stats(ffi: &MpvFfi, handle: *mut c_void) -> Option<Value> {
    if get_prop_flag(ffi, handle, "idle-active").unwrap_or(false) {
        return None;
    }

    let speed_bps = get_prop_i64(ffi, handle, "cache-speed")
        .filter(|&v| v >= 0)
        .map(|v| v as f64)
        .or_else(|| get_prop_f64(ffi, handle, "cache-speed").filter(|&v| v >= 0.0));
    let buffer_ahead_sec =
        get_prop_f64(ffi, handle, "demuxer-cache-duration").filter(|&v| v >= 0.0);
    let cache_idle = get_prop_flag(ffi, handle, "demuxer-cache-idle");
    let display_fps = get_prop_f64(ffi, handle, "estimated-vf-fps")
        .filter(|&v| v > 0.0 && v <= 240.0)
        .map(|v| (v * 100.0).round() / 100.0);
    let vo_drops = get_prop_i64(ffi, handle, "frame-drop-count").unwrap_or(0).max(0);
    let dec_drops = get_prop_i64(ffi, handle, "decoder-frame-drop-count")
        .unwrap_or(0)
        .max(0);
    let dropped_frames = vo_drops + dec_drops;
    let video_bitrate_bps = get_prop_f64(ffi, handle, "video-bitrate")
        .filter(|&v| v > 0.0)
        .map(|v| v / 8.0);
    let audio_bitrate_bps = get_prop_f64(ffi, handle, "audio-bitrate")
        .filter(|&v| v > 0.0)
        .map(|v| v / 8.0);

    Some(json!({
        "speedBps": speed_bps,
        "bufferAheadSec": buffer_ahead_sec,
        "cacheIdle": cache_idle,
        "displayFps": display_fps,
        "droppedFrames": dropped_frames,
        "videoBitrateBps": video_bitrate_bps,
        "audioBitrateBps": audio_bitrate_bps,
    }))
}

pub fn normalize_video_codec(raw: &str) -> String {
    let low = raw.to_ascii_lowercase();
    if low.contains("hevc") || low.contains("h265") || low.contains("265") {
        "HEVC".to_string()
    } else if low.contains("h264") || low.contains("avc") {
        "H.264".to_string()
    } else if low.contains("av1") || low.contains("av01") {
        "AV1".to_string()
    } else if low.contains("vp9") {
        "VP9".to_string()
    } else if low.contains("vc1") {
        "VC-1".to_string()
    } else if low.contains("mpeg2") {
        "MPEG2".to_string()
    } else {
        raw.to_ascii_uppercase()
    }
}

pub fn normalize_audio_codec(raw: &str) -> String {
    let low = raw.to_ascii_lowercase();
    if low.contains("truehd") {
        "TrueHD".to_string()
    } else if low.contains("eac3") || low.contains("e-ac-3") {
        "E-AC-3".to_string()
    } else if low.contains("ac3") {
        "AC-3".to_string()
    } else if low.contains("dts") {
        "DTS".to_string()
    } else if low.contains("flac") {
        "FLAC".to_string()
    } else if low.contains("opus") {
        "Opus".to_string()
    } else if low.contains("aac") {
        "AAC".to_string()
    } else if low.contains("mp3") {
        "MP3".to_string()
    } else {
        raw.to_ascii_uppercase()
    }
}

pub fn format_channels(count: i64) -> Option<String> {
    match count {
        8 => Some("7.1".into()),
        6 => Some("5.1".into()),
        2 => Some("2.0".into()),
        1 => Some("1.0".into()),
        n if n > 0 => Some(format!("{}ch", n)),
        _ => None,
    }
}

fn collect_media_info(ffi: &MpvFfi, handle: *mut c_void) -> Option<Value> {
    let width = get_prop_i64(ffi, handle, "video-params/w")
        .or_else(|| get_prop_i64(ffi, handle, "dwidth"))
        .unwrap_or(0);
    let height = get_prop_i64(ffi, handle, "video-params/h")
        .or_else(|| get_prop_i64(ffi, handle, "dheight"))
        .unwrap_or(0);
    let duration = get_prop_f64(ffi, handle, "duration").unwrap_or(0.0);
    if width <= 0 && height <= 0 && duration <= 0.0 {
        return None;
    }

    let container = get_prop_string(ffi, handle, "file-format").map(|fmt| {
        let first = fmt.split(',').next().unwrap_or(&fmt).trim();
        match first {
            "matroska" => "MKV".to_string(),
            "mov" => "MP4".to_string(),
            "mpegts" => "TS".to_string(),
            "hls" => "HLS".to_string(),
            other => other.to_ascii_uppercase(),
        }
    });

    let mut video_codec = get_prop_string(ffi, handle, "video-codec")
        .or_else(|| get_prop_string(ffi, handle, "video-format"))
        .map(|s| normalize_video_codec(&s));

    if let Some(ref mut vc) = video_codec {
        let pixfmt = get_prop_string(ffi, handle, "video-params/pixelformat").unwrap_or_default();
        let primaries = get_prop_string(ffi, handle, "video-params/primaries").unwrap_or_default();
        let gamma = get_prop_string(ffi, handle, "video-params/gamma").unwrap_or_default();
        if pixfmt.contains("10") || pixfmt.contains("p010") {
            vc.push_str(" 10bit");
        }
        if gamma.eq_ignore_ascii_case("pq") || primaries.eq_ignore_ascii_case("bt.2020") {
            vc.push_str(" HDR");
        } else if gamma.eq_ignore_ascii_case("hlg") {
            vc.push_str(" HLG");
        }
    }

    let audio_codec =
        get_prop_string(ffi, handle, "audio-codec-name").map(|s| normalize_audio_codec(&s));
    let audio_channels =
        get_prop_i64(ffi, handle, "audio-params/channel-count").and_then(format_channels);
    let fps = get_prop_f64(ffi, handle, "container-fps")
        .or_else(|| get_prop_f64(ffi, handle, "estimated-vf-fps"))
        .map(|v| (v * 100.0).round() / 100.0);

    Some(json!({
        "width": width,
        "height": height,
        "duration": duration,
        "container": container,
        "videoCodec": video_codec,
        "audioCodec": audio_codec,
        "audioChannels": audio_channels,
        "fps": fps,
    }))
}

fn format_track_lang_label(raw: &str) -> String {
    let low = raw.trim().to_ascii_lowercase();
    match low.as_str() {
        "chs" | "zh-cn" | "zh-hans" | "zh_cn" | "sc" | "gb" => "简体中文".to_string(),
        "cht" | "zh-tw" | "zh-hk" | "zh-hant" | "zh_tw" | "tc" | "big5" => "繁体中文".to_string(),
        "chi" | "zho" | "zh" | "cmn" => "中文".to_string(),
        "eng" | "en" | "en-us" | "en-gb" => "英文".to_string(),
        "jpn" | "ja" => "日语".to_string(),
        "kor" | "ko" => "韩语".to_string(),
        "fre" | "fra" | "fr" => "法语".to_string(),
        "ger" | "deu" | "de" => "德语".to_string(),
        "spa" | "es" => "西班牙语".to_string(),
        "rus" | "ru" => "俄语".to_string(),
        "ita" | "it" => "意大利语".to_string(),
        "por" | "pt" => "葡萄牙语".to_string(),
        "tha" | "th" => "泰语".to_string(),
        "vie" | "vi" => "越南语".to_string(),
        "ind" | "id" => "印尼语".to_string(),
        "ara" | "ar" => "阿拉伯语".to_string(),
        "und" | "" => String::new(),
        _ => raw.trim().to_string(),
    }
}

fn format_sub_codec_short(raw: &str) -> String {
    let low = raw.trim().to_ascii_lowercase();
    match low.as_str() {
        "subrip" | "srt" => "SRT".to_string(),
        "ass" | "ssa" => "ASS".to_string(),
        "webvtt" | "vtt" => "VTT".to_string(),
        "hdmv_pgs_subtitle" | "pgs" => "PGS".to_string(),
        "dvd_subtitle" | "vobsub" => "VobSub".to_string(),
        "mov_text" => "TX3G".to_string(),
        "" => String::new(),
        _ => raw.trim().to_ascii_uppercase(),
    }
}

fn collect_tracks(ffi: &MpvFfi, handle: *mut c_void) -> Option<Value> {
    let count = get_prop_i64(ffi, handle, "track-list/count").unwrap_or(0);
    let mut audio = Vec::new();
    let mut subtitle = Vec::new();

    for i in 0..count {
        let prefix = format!("track-list/{}", i);
        let kind = get_prop_string(ffi, handle, &format!("{}/type", prefix)).unwrap_or_default();
        if kind != "audio" && kind != "sub" {
            continue;
        }
        let id = get_prop_i64(ffi, handle, &format!("{}/id", prefix)).unwrap_or(0);
        if id <= 0 {
            continue;
        }
        let title = get_prop_string(ffi, handle, &format!("{}/title", prefix))
            .unwrap_or_default()
            .trim()
            .to_string();
        let lang = get_prop_string(ffi, handle, &format!("{}/lang", prefix))
            .unwrap_or_default()
            .trim()
            .to_string();
        let codec = get_prop_string(ffi, handle, &format!("{}/codec", prefix))
            .unwrap_or_default()
            .trim()
            .to_string();
        let selected = get_prop_flag(ffi, handle, &format!("{}/selected", prefix)).unwrap_or(false);
        let external = get_prop_flag(ffi, handle, &format!("{}/external", prefix)).unwrap_or(false);

        let lang_label = format_track_lang_label(&lang);
        let codec_short = if kind == "sub" {
            format_sub_codec_short(&codec)
        } else {
            normalize_audio_codec(&codec)
        };

        let label = match (title.is_empty(), lang_label.is_empty(), codec_short.is_empty()) {
            (false, false, false) => {
                if title.contains(&lang_label) {
                    format!("{} [{}]", title, codec_short)
                } else {
                    format!("{} · {} [{}]", lang_label, title, codec_short)
                }
            }
            (false, false, true) => {
                if title.contains(&lang_label) {
                    title.clone()
                } else {
                    format!("{} · {}", lang_label, title)
                }
            }
            (false, true, false) => format!("{} [{}]", title, codec_short),
            (false, true, true) => title.clone(),
            (true, false, false) => format!("{} [{}]", lang_label, codec_short),
            (true, false, true) => lang_label.clone(),
            (true, true, false) => format!("轨道 #{} [{}]", id, codec_short),
            (true, true, true) => format!("轨道 #{}", id),
        };

        let item = json!({
            "id": id,
            "label": label,
            "lang": if lang.is_empty() { Value::Null } else { Value::String(lang) },
            "codec": if codec_short.is_empty() { Value::Null } else { Value::String(codec_short) },
            "external": external,
            "selected": selected,
        });

        match kind.as_str() {
            "audio" => audio.push(item),
            "sub" => subtitle.push(item),
            _ => {}
        }
    }

    Some(json!({
        "audio": audio,
        "subtitle": subtitle,
    }))
}

pub struct MpvEngine {
    search_dirs: Vec<PathBuf>,
    settings: Mutex<MpvSettings>,
    wid: Mutex<Option<i64>>,
    #[cfg(target_os = "macos")]
    macos_overlay: Mutex<Option<Arc<WindowOverlay>>>,
    event_sink: Mutex<Option<EventSink>>,
    instance: Mutex<Option<RunningInstance>>,
    last_error: Mutex<Option<String>>,
    ffi_cache: Mutex<Option<Arc<MpvFfi>>>,
}

impl MpvEngine {
    pub fn new(search_dirs: Vec<PathBuf>, settings: MpvSettings) -> Self {
        let ffi_res = MpvFfi::load(&search_dirs);
        let (ffi_cache, last_error) = match ffi_res {
            Ok(ffi) => (Some(ffi), None),
            Err(err) => (None, Some(err)),
        };
        Self {
            search_dirs,
            settings: Mutex::new(settings),
            wid: Mutex::new(None),
            #[cfg(target_os = "macos")]
            macos_overlay: Mutex::new(None),
            event_sink: Mutex::new(None),
            instance: Mutex::new(None),
            last_error: Mutex::new(last_error),
            ffi_cache: Mutex::new(ffi_cache),
        }
    }

    #[cfg(target_os = "macos")]
    pub fn set_macos_overlay(&self, overlay: Arc<WindowOverlay>) {
        if let Ok(s) = self.settings.lock() {
            overlay.set_edr(s.hdr_passthrough);
        }
        if let Ok(mut guard) = self.macos_overlay.lock() {
            *guard = Some(overlay);
        }
    }

    pub fn set_event_sink(&self, sink: EventSink) {
        if let Ok(mut guard) = self.event_sink.lock() {
            *guard = Some(sink);
        }
    }

    pub fn set_wid(&self, wid: Option<i64>) {
        if let Ok(mut guard) = self.wid.lock() {
            *guard = wid;
        }
    }

    pub fn update_settings(&self, new_settings: MpvSettings) {
        if let Ok(mut s) = self.settings.lock() {
            *s = new_settings.clone();
        }
        #[cfg(target_os = "macos")]
        if let Ok(guard) = self.macos_overlay.lock() {
            if let Some(ref ov) = *guard {
                ov.set_edr(new_settings.hdr_passthrough);
            }
        }
        if let Ok(guard) = self.instance.lock() {
            if let Some(ref inst) = *guard {
                inst.apply_runtime_settings(&new_settings);
            }
        }
    }

    pub fn status(&self) -> MpvEngineStatus {
        let ffi_opt = self.ffi_cache.lock().ok().and_then(|g| g.clone());
        let initialized = self
            .instance
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        let err = self.last_error.lock().ok().and_then(|g| g.clone());
        match ffi_opt {
            Some(ffi) => MpvEngineStatus {
                available: true,
                initialized,
                api_version: Some(ffi.api_version.clone()),
                library_path: Some(ffi.loaded_path.clone()),
                error: None,
            },
            None => MpvEngineStatus {
                available: false,
                initialized: false,
                api_version: None,
                library_path: None,
                error: err,
            },
        }
    }

    fn ensure_instance(&self) -> Result<(), String> {
        let mut guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if guard.is_some() {
            return Ok(());
        }

        let ffi = {
            let mut cache = self
                .ffi_cache
                .lock()
                .map_err(|_| "ffi cache poisoned".to_string())?;
            if let Some(ref existing) = *cache {
                existing.clone()
            } else {
                match MpvFfi::load(&self.search_dirs) {
                    Ok(loaded) => {
                        *cache = Some(loaded.clone());
                        if let Ok(mut le) = self.last_error.lock() {
                            *le = None;
                        }
                        loaded
                    }
                    Err(e) => {
                        if let Ok(mut le) = self.last_error.lock() {
                            *le = Some(e.clone());
                        }
                        return Err(e);
                    }
                }
            }
        };

        let raw_handle = unsafe { (ffi.create)() };
        if raw_handle.is_null() {
            return Err("mpv_create 返回空指针".to_string());
        }

        let settings = self
            .settings
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let wid_opt = self.wid.lock().ok().and_then(|g| *g);

        #[cfg(not(target_os = "macos"))]
        if let Some(wid) = wid_opt {
            // Bind native Win32 child HWND for zero-copy GPU rendering
            let _ = set_option_raw(&ffi, raw_handle, "wid", &wid.to_string());
        }
        #[cfg(target_os = "macos")]
        let _ = wid_opt;

        // Apply tuned libmpv baseline (Windows: gpu-next + d3d11/d3d11va + WASAPI;
        // macOS: vo=libmpv + CAOpenGLLayer + VideoToolbox + CoreAudio)
        let cache_str = format!("{}MiB", settings.cache_mb.clamp(64, 1024));
        let hwdec_effective = {
            #[cfg(target_os = "macos")]
            {
                if settings.hwdec.eq_ignore_ascii_case("d3d11va") || settings.hwdec.trim().is_empty() {
                    "videotoolbox"
                } else {
                    settings.hwdec.as_str()
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                settings.hwdec.as_str()
            }
        };
        let base_options: Vec<(&str, &str)> = vec![
            #[cfg(target_os = "macos")]
            ("vo", "libmpv"),
            #[cfg(not(target_os = "macos"))]
            ("vo", "gpu-next"),
            #[cfg(not(target_os = "macos"))]
            ("gpu-api", settings.gpu_api.as_str()),
            ("hwdec", hwdec_effective),
            ("hwdec-codecs", "all"),
            ("tone-mapping", "bt.2446a"),
            ("gamut-mapping-mode", "perceptual"),
            ("hdr-compute-peak", "yes"),
            (
                "target-colorspace-hint",
                if settings.hdr_passthrough { "yes" } else { "no" },
            ),
            ("profile", "high-quality"),
            (
                "scale",
                if settings.shader_preset == "anime4k-hq" {
                    "ewa_lanczos4sharpest"
                } else {
                    "ewa_lanczossharp"
                },
            ),
            ("cscale", "ewa_lanczos"),
            ("dscale", "mitchell"),
            ("dither-depth", "auto"),
            (
                "deband",
                if settings.deband || settings.shader_preset == "anime4k-hq" {
                    "yes"
                } else {
                    "no"
                },
            ),
            #[cfg(target_os = "windows")]
            ("ao", "wasapi"),
            #[cfg(target_os = "macos")]
            ("ao", "coreaudio"),
            ("audio-channels", "auto-safe"),
            (
                "audio-spdif",
                if settings.audio_passthrough {
                    "ac3,eac3,dts-hd,truehd"
                } else {
                    ""
                },
            ),
            ("cache", "yes"),
            ("cache-secs", "120"),
            ("demuxer-max-bytes", cache_str.as_str()),
            ("demuxer-max-back-bytes", "64MiB"),
            ("demuxer-readahead-secs", "120"),
            ("stream-buffer-size", "4MiB"),
            ("network-timeout", "30"),
            (
                "stream-lavf-o",
                "reconnect=1,reconnect_streamed=1,reconnect_delay_max=5",
            ),
            ("tls-verify", "no"),
            ("slang", "chs,zh-cn,zh-hans,chi,zho,zh,cht,zh-tw,zh-hant,eng,en"),
            ("sub-auto", "fuzzy"),
            ("blend-subtitles", "no"),
            ("keepaspect", "yes"),
            ("osc", "no"),
            ("osd-level", "0"),
            ("idle", "yes"),
            ("keep-open", "no"),
            ("input-default-bindings", "no"),
            ("input-vo-keyboard", "no"),
        ];

        for (k, v) in base_options {
            let _ = set_option_raw(&ffi, raw_handle, k, v);
        }

        let init_rc = unsafe { (ffi.initialize)(raw_handle) };
        if init_rc < 0 {
            let msg = ffi.err_text(init_rc);
            unsafe { (ffi.terminate_destroy)(raw_handle) };
            return Err(format!("mpv_initialize 失败: {}", msg));
        }

        #[cfg(target_os = "macos")]
        let macos_overlay_attached = {
            let ov = self.macos_overlay.lock().ok().and_then(|g| g.clone());
            if let (Some(ref overlay), Some(fns)) = (&ov, ffi.render_fns) {
                overlay.set_edr(settings.hdr_passthrough);
                overlay.attach_mpv_render(raw_handle, fns);
            }
            ov
        };

        // Observe playback & metadata properties
        let observed: &[(&str, u64, c_int)] = &[
            ("time-pos", OBS_TIME_POS, MPV_FORMAT_DOUBLE),
            ("duration", OBS_DURATION, MPV_FORMAT_DOUBLE),
            ("demuxer-cache-time", OBS_CACHE_TIME, MPV_FORMAT_DOUBLE),
            ("pause", OBS_PAUSE, MPV_FORMAT_FLAG),
            ("paused-for-cache", OBS_PAUSED_FOR_CACHE, MPV_FORMAT_FLAG),
            ("track-list", OBS_TRACK_LIST, MPV_FORMAT_NONE),
            ("sid", OBS_TRACK_LIST, MPV_FORMAT_NONE),
            ("aid", OBS_TRACK_LIST, MPV_FORMAT_NONE),
            ("video-params/w", OBS_VIDEO_W, MPV_FORMAT_INT64),
            ("video-codec", OBS_VIDEO_CODEC, MPV_FORMAT_STRING),
            ("audio-codec-name", OBS_AUDIO_CODEC, MPV_FORMAT_STRING),
        ];
        for &(name, uid, fmt) in observed {
            if let Ok(c_name) = CString::new(name) {
                unsafe {
                    (ffi.observe_property)(raw_handle, uid, c_name.as_ptr(), fmt);
                }
            }
        }

        let handle_arc = Arc::new(RawMpvHandle(raw_handle));
        let shutdown = Arc::new(AtomicBool::new(false));
        let pending_subs = Arc::new(Mutex::new(Vec::<MpvSubTrackInput>::new()));
        let sink_opt = self.event_sink.lock().ok().and_then(|g| g.clone());

        let t_ffi = ffi.clone();
        let t_handle = handle_arc.clone();
        let t_shutdown = shutdown.clone();
        let t_subs = pending_subs.clone();

        let event_thread = std::thread::Builder::new()
            .name("cinebox-mpv-events".to_string())
            .spawn(move || {
                let emit = |event_type: &str, payload: Value| {
                    if let Some(ref sink) = sink_opt {
                        sink(MpvBridgeEvent {
                            event_type: event_type.to_string(),
                            payload,
                        });
                    }
                };

                let mut last_time_emit = Instant::now() - Duration::from_secs(1);
                let mut last_time_val: f64 = -10.0;
                let mut last_stats_emit = Instant::now() - Duration::from_secs(1);

                while !t_shutdown.load(Ordering::Relaxed) {
                    if last_stats_emit.elapsed() >= Duration::from_millis(500) {
                        last_stats_emit = Instant::now();
                        if let Some(stats) = collect_runtime_stats(&t_ffi, t_handle.0) {
                            emit("stats", stats);
                        }
                    }
                    let ev_ptr = unsafe { (t_ffi.wait_event)(t_handle.0, 0.25) };
                    if ev_ptr.is_null() {
                        continue;
                    }
                    let ev = unsafe { &*ev_ptr };
                    match ev.event_id {
                        MPV_EVENT_NONE => {}
                        MPV_EVENT_SHUTDOWN => break,
                        MPV_EVENT_START_FILE => {
                            emit("loading", Value::Bool(true));
                        }
                        MPV_EVENT_FILE_LOADED => {
                            // Attach any queued external subtitles
                            if let Ok(mut subs) = t_subs.lock() {
                                for sub in subs.drain(..) {
                                    if !sub.url.trim().is_empty() {
                                        let _ = command_raw(
                                            &t_ffi,
                                            t_handle.0,
                                            &["sub-add", sub.url.trim(), "auto", sub.name.trim()],
                                        );
                                    }
                                }
                            }
                            emit("loading", Value::Bool(false));
                            let dur = get_prop_f64(&t_ffi, t_handle.0, "duration").unwrap_or(0.0);
                            if dur > 0.0 {
                                emit("duration", json!(dur));
                            }
                            emit("ready", json!({ "duration": dur }));
                            if let Some(info) = collect_media_info(&t_ffi, t_handle.0) {
                                emit("mediaInfo", info);
                            }
                            if let Some(tracks) = collect_tracks(&t_ffi, t_handle.0) {
                                emit("tracks", tracks);
                            }
                        }
                        MPV_EVENT_PLAYBACK_RESTART => {
                            emit("loading", Value::Bool(false));
                        }
                        MPV_EVENT_END_FILE => {
                            if !ev.data.is_null() {
                                let end = unsafe { &*(ev.data as *const MpvEventEndFile) };
                                if end.reason == MPV_END_FILE_REASON_EOF {
                                    emit("ended", json!({ "reason": "eof" }));
                                } else if end.reason == MPV_END_FILE_REASON_ERROR {
                                    emit(
                                        "error",
                                        json!({ "message": t_ffi.err_text(end.error) }),
                                    );
                                }
                            }
                        }
                        MPV_EVENT_PROPERTY_CHANGE => {
                            if ev.data.is_null() {
                                continue;
                            }
                            let prop = unsafe { &*(ev.data as *const MpvEventProperty) };
                            match ev.reply_userdata {
                                OBS_TIME_POS if prop.format == MPV_FORMAT_DOUBLE && !prop.data.is_null() => {
                                    let t = unsafe { *(prop.data as *const c_double) };
                                    if t.is_finite() {
                                        let jumped = (t - last_time_val).abs() >= 1.0;
                                        if jumped || last_time_emit.elapsed() >= Duration::from_millis(180) {
                                            last_time_emit = Instant::now();
                                            last_time_val = t;
                                            emit("time", json!(t));
                                        }
                                    }
                                }
                                OBS_DURATION if prop.format == MPV_FORMAT_DOUBLE && !prop.data.is_null() => {
                                    let d = unsafe { *(prop.data as *const c_double) };
                                    if d.is_finite() && d > 0.0 {
                                        emit("duration", json!(d));
                                    }
                                }
                                OBS_CACHE_TIME if prop.format == MPV_FORMAT_DOUBLE && !prop.data.is_null() => {
                                    let c = unsafe { *(prop.data as *const c_double) };
                                    if c.is_finite() && c >= 0.0 {
                                        emit("buffered", json!(c));
                                    }
                                }
                                OBS_PAUSE if prop.format == MPV_FORMAT_FLAG && !prop.data.is_null() => {
                                    let paused = unsafe { *(prop.data as *const c_int) != 0 };
                                    emit("paused", Value::Bool(paused));
                                }
                                OBS_PAUSED_FOR_CACHE if prop.format == MPV_FORMAT_FLAG && !prop.data.is_null() => {
                                    let buffering = unsafe { *(prop.data as *const c_int) != 0 };
                                    emit("loading", Value::Bool(buffering));
                                }
                                OBS_TRACK_LIST => {
                                    if let Some(tracks) = collect_tracks(&t_ffi, t_handle.0) {
                                        emit("tracks", tracks);
                                    }
                                }
                                OBS_VIDEO_W | OBS_VIDEO_CODEC | OBS_AUDIO_CODEC => {
                                    if let Some(info) = collect_media_info(&t_ffi, t_handle.0) {
                                        emit("mediaInfo", info);
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }
                }
            })
            .map_err(|e| format!("无法启动 mpv 事件线程: {}", e))?;

        *guard = Some(RunningInstance {
            ffi,
            handle: handle_arc,
            shutdown,
            pending_subs,
            _event_thread: event_thread,
            #[cfg(target_os = "macos")]
            macos_overlay: macos_overlay_attached,
        });
        Ok(())
    }

    pub fn load(&self, opts: MpvLoadOpts) -> Result<(), String> {
        if opts.url.trim().is_empty() {
            return Err("播放地址为空".to_string());
        }
        self.ensure_instance()?;

        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        let inst = guard
            .as_ref()
            .ok_or_else(|| "mpv 实例未初始化".to_string())?;

        // Reset previous stream headers so no Cookie/Referer leaks between sources
        let _ = inst.set_property_str("user-agent", "libmpv");
        let _ = inst.set_property_str("referrer", "");
        let _ = inst.set_property_string_list("http-header-fields", &[]);

        let mut extra_headers: Vec<String> = Vec::new();
        for (k, v) in &opts.headers {
            let key = k.trim();
            let val = v.trim();
            if key.is_empty() || val.is_empty() {
                continue;
            }
            if key.eq_ignore_ascii_case("user-agent") {
                let _ = inst.set_property_str("user-agent", val);
            } else if key.eq_ignore_ascii_case("referer") || key.eq_ignore_ascii_case("referrer") {
                let _ = inst.set_property_str("referrer", val);
            } else if !key.eq_ignore_ascii_case("host") {
                extra_headers.push(format!("{}: {}", key, val));
            }
        }
        if !extra_headers.is_empty() {
            let _ = inst.set_property_string_list("http-header-fields", &extra_headers);
        }

        if let Some(start) = opts.start_sec.filter(|s| s.is_finite() && *s > 0.5) {
            let _ = inst.set_property_str("start", &format!("+{:.3}", start));
        } else {
            let _ = inst.set_property_str("start", "none");
        }

        if let Some(title) = opts.title.as_deref().filter(|t| !t.trim().is_empty()) {
            let _ = inst.set_option("force-media-title", title);
        }

        if let Ok(mut subs) = inst.pending_subs.lock() {
            *subs = opts.subs;
        }

        let _ = inst.set_property_flag("pause", false);
        inst.command(&["loadfile", opts.url.trim(), "replace"])
    }

    pub fn stop(&self) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            if let Ok(mut subs) = inst.pending_subs.lock() {
                subs.clear();
            }
            let _ = inst.command(&["stop"]);
        }
        Ok(())
    }

    pub fn play(&self) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            inst.set_property_flag("pause", false)?;
        }
        Ok(())
    }

    pub fn pause(&self) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            inst.set_property_flag("pause", true)?;
        }
        Ok(())
    }

    pub fn seek(&self, sec: f64) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            let target = format!("{:.3}", sec.max(0.0));
            inst.command(&["seek", &target, "absolute"])?;
        }
        Ok(())
    }

    pub fn set_volume(&self, vol01: f64) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            let vol_pct = (vol01.clamp(0.0, 1.0) * 100.0).round();
            inst.set_property_f64("volume", vol_pct)?;
        }
        Ok(())
    }

    pub fn set_muted(&self, muted: bool) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            inst.set_property_flag("mute", muted)?;
        }
        Ok(())
    }

    pub fn set_rate(&self, rate: f64) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            let clamped = rate.clamp(0.25, 4.0);
            inst.set_property_f64("speed", clamped)?;
        }
        Ok(())
    }

    pub fn set_fit_mode(&self, mode: &str) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            match mode {
                "cover" => {
                    let _ = inst.set_property_str("keepaspect", "yes");
                    let _ = inst.set_property_f64("panscan", 1.0);
                }
                "fill" => {
                    let _ = inst.set_property_f64("panscan", 0.0);
                    let _ = inst.set_property_str("keepaspect", "no");
                }
                _ => {
                    let _ = inst.set_property_f64("panscan", 0.0);
                    let _ = inst.set_property_str("keepaspect", "yes");
                }
            }
        }
        Ok(())
    }

    pub fn select_audio(&self, id: i64) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            if id <= 0 {
                inst.set_property_str("aid", "no")?;
            } else {
                inst.set_property_str("aid", &id.to_string())?;
            }
        }
        Ok(())
    }

    pub fn select_sub(&self, id: i64) -> Result<(), String> {
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        if let Some(ref inst) = *guard {
            if id <= 0 {
                inst.set_property_str("sid", "no")?;
            } else {
                inst.set_property_str("sid", &id.to_string())?;
            }
        }
        Ok(())
    }

    pub fn add_sub(&self, url: &str, title: Option<&str>) -> Result<(), String> {
        let clean_url = url.trim();
        if clean_url.is_empty() {
            return Err("字幕地址为空".to_string());
        }
        let guard = self
            .instance
            .lock()
            .map_err(|_| "mpv engine mutex poisoned".to_string())?;
        let Some(ref inst) = *guard else {
            return Err("mpv 实例尚未初始化".to_string());
        };
        let clean_title = title.map(str::trim).filter(|s| !s.is_empty());
        if let Some(t) = clean_title {
            inst.command(&["sub-add", clean_url, "select", t])
        } else {
            inst.command(&["sub-add", clean_url, "select"])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_codec_and_channel_normalization() {
        assert_eq!(normalize_video_codec("hevc (Main 10)"), "HEVC");
        assert_eq!(normalize_video_codec("h264"), "H.264");
        assert_eq!(normalize_video_codec("av1"), "AV1");
        assert_eq!(normalize_audio_codec("truehd"), "TrueHD");
        assert_eq!(normalize_audio_codec("eac3"), "E-AC-3");
        assert_eq!(normalize_audio_codec("aac"), "AAC");
        assert_eq!(format_channels(8).as_deref(), Some("7.1"));
        assert_eq!(format_channels(6).as_deref(), Some("5.1"));
        assert_eq!(format_channels(2).as_deref(), Some("2.0"));
    }
}
