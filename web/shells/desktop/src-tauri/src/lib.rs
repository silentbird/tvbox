pub mod cookie_login;
pub mod local_bridge;
pub mod mini_window;
pub mod mpv_engine;
pub mod offline_store;
pub mod server_config;
pub mod updater;
pub mod window_overlay;

use crate::cookie_login::{close_login_window, open_login_window, read_login_cookies, CookieReadResult};
use crate::local_bridge::{LocalBridge, RegisterRuleRequest, RegisterRuleResponse};
use crate::mini_window::{parse_resize_direction, MiniModeOpts, MiniWindowController};
use crate::mpv_engine::{MpvEngine, MpvEngineStatus, MpvLoadOpts};
use crate::offline_store::{
    OfflineDownloadRequest, OfflineDownloadResponse, OfflineMediaItem, OfflineStore, OfflineUsage,
};
use crate::server_config::{
    default_config_path, load_config, normalize_endpoint_url, probe_all_endpoints, probe_endpoint,
    save_config, select_best_endpoint, AppConfig, EndpointHealth, ServerEndpoint,
};
use crate::updater::DesktopUpdater;
use crate::window_overlay::{OverlayRect, WindowOverlay};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use url::Url;

const BRIDGE_INIT_SCRIPT_TEMPLATE: &str = include_str!("bridge_init.js");

pub struct AppState {
    pub config_path: PathBuf,
    pub config: Mutex<AppConfig>,
    pub bridge: LocalBridge,
    pub offline: Arc<OfflineStore>,
    pub mpv: Arc<MpvEngine>,
    pub overlay: Arc<WindowOverlay>,
    pub mini_window: Arc<MiniWindowController>,
    pub updater: Arc<DesktopUpdater>,
    pub launcher_url: Url,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopDiagnostics {
    pub platform: String,
    pub arch: String,
    pub local_proxy_base_url: String,
    pub mpv: MpvEngineStatus,
    pub config_path: String,
}

fn current_platform_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "windows"
    }
}

fn current_arch_name() -> &'static str {
    #[cfg(target_arch = "aarch64")]
    {
        "arm64"
    }
    #[cfg(not(target_arch = "aarch64"))]
    {
        "x64"
    }
}

// =========================================================================
// Shared JS Bridge Commands (called by window.__CINEBOX_DESKTOP__)
// =========================================================================

#[tauri::command]
async fn live_cookie_open(app: AppHandle, platform: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_login_window(&app, &platform))
        .await
        .map_err(|e| format!("打开登录窗口任务异常: {e}"))?
}

#[tauri::command]
async fn live_cookie_read(app: AppHandle, platform: String) -> Result<CookieReadResult, String> {
    tauri::async_runtime::spawn_blocking(move || read_login_cookies(&app, &platform))
        .await
        .map_err(|e| format!("读取 Cookie 任务异常: {e}"))?
}

#[tauri::command]
async fn live_cookie_close(app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || close_login_window(&app))
        .await
        .map_err(|e| format!("关闭登录窗口任务异常: {e}"))?
}

#[tauri::command]
fn bridge_register_rule(
    state: State<'_, AppState>,
    rule: RegisterRuleRequest,
) -> RegisterRuleResponse {
    state.bridge.register_rule(rule)
}

#[tauri::command]
fn mpv_load(state: State<'_, AppState>, opts: MpvLoadOpts) -> Result<(), String> {
    state.mpv.load(opts)
}

fn hide_overlay_on_ui_thread(app: &AppHandle, overlay: &Arc<WindowOverlay>) {
    let overlay = Arc::clone(overlay);
    let _ = app.run_on_main_thread(move || {
        overlay.hide();
    });
}

#[tauri::command]
fn mpv_stop(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    hide_overlay_on_ui_thread(&app, &state.overlay);
    state.mpv.stop()
}

#[tauri::command]
fn mpv_play(state: State<'_, AppState>) -> Result<(), String> {
    state.mpv.play()
}

#[tauri::command]
fn mpv_pause(state: State<'_, AppState>) -> Result<(), String> {
    state.mpv.pause()
}

#[tauri::command]
fn mpv_seek(state: State<'_, AppState>, sec: f64) -> Result<(), String> {
    state.mpv.seek(sec)
}

#[tauri::command]
fn mpv_set_volume(state: State<'_, AppState>, vol01: f64) -> Result<(), String> {
    state.mpv.set_volume(vol01)
}

#[tauri::command]
fn mpv_set_muted(state: State<'_, AppState>, muted: bool) -> Result<(), String> {
    state.mpv.set_muted(muted)
}

#[tauri::command]
fn mpv_set_rate(state: State<'_, AppState>, rate: f64) -> Result<(), String> {
    state.mpv.set_rate(rate)
}

#[tauri::command]
fn mpv_set_fit_mode(state: State<'_, AppState>, mode: String) -> Result<(), String> {
    state.mpv.set_fit_mode(&mode)
}

#[tauri::command]
fn mpv_select_audio(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    state.mpv.select_audio(id)
}

#[tauri::command]
fn mpv_select_sub(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    state.mpv.select_sub(id)
}

#[tauri::command]
fn mpv_add_sub(
    state: State<'_, AppState>,
    url: String,
    title: Option<String>,
) -> Result<(), String> {
    state.mpv.add_sub(&url, title.as_deref())
}

#[tauri::command]
fn mpv_set_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    rect: OverlayRect,
) -> Result<(), String> {
    let overlay = Arc::clone(&state.overlay);
    app.run_on_main_thread(move || {
        overlay.set_bounds(&rect);
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn window_set_mini_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    opts: MiniModeOpts,
) -> Result<bool, String> {
    let Some(win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    state
        .mini_window
        .set_mini_mode(&app, &win, &state.overlay, &opts)
}

#[tauri::command]
fn window_set_always_on_top(
    app: AppHandle,
    state: State<'_, AppState>,
    always_on_top: bool,
) -> Result<bool, String> {
    let Some(win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    state
        .mini_window
        .set_always_on_top(&app, &win, &state.overlay, always_on_top)
}

#[tauri::command]
fn window_start_dragging(app: AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    win.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_start_resize_dragging(app: AppHandle, direction: String) -> Result<(), String> {
    let Some(win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    let dir = parse_resize_direction(&direction)?;
    win.as_ref()
        .window()
        .start_resize_dragging(dir)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_server_settings(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    hide_overlay_on_ui_thread(&app, &state.overlay);
    let _ = state.mpv.stop();
    let Some(win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    state.mini_window.exit_if_active(&app, &win, &state.overlay);
    let mut target = state.launcher_url.clone();
    target.set_fragment(Some("settings"));
    win.navigate(target).map_err(|e| e.to_string())
}

#[tauri::command]
fn updater_start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    file_name: Option<String>,
) -> Result<(), String> {
    state.updater.start_download(app, url, file_name)
}

#[tauri::command]
fn updater_cancel_download(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.updater.cancel_download(&app);
    Ok(())
}

#[tauri::command]
fn updater_install_and_restart(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    hide_overlay_on_ui_thread(&app, &state.overlay);
    let _ = state.mpv.stop();
    if let Some(win) = app.get_webview_window("main") {
        state.mini_window.exit_if_active(&app, &win, &state.overlay);
    }
    state.updater.install_and_restart(&app)
}

#[tauri::command]
fn updater_open_external_url(url: String) -> Result<(), String> {
    crate::updater::open_external_url(&url)
}

#[tauri::command]
async fn offline_download(
    state: State<'_, AppState>,
    req: OfflineDownloadRequest,
) -> Result<OfflineDownloadResponse, String> {
    Ok(state.offline.download(req).await)
}

#[tauri::command]
fn offline_cancel(state: State<'_, AppState>, id: String) -> bool {
    state.offline.cancel(&id)
}

#[tauri::command]
fn offline_remove(state: State<'_, AppState>, id: String) -> bool {
    state.offline.remove(&id)
}

#[tauri::command]
fn offline_get(state: State<'_, AppState>, id: String) -> Option<OfflineMediaItem> {
    state.offline.get(&id)
}

#[tauri::command]
fn offline_list(state: State<'_, AppState>, kind: Option<String>) -> Vec<OfflineMediaItem> {
    state.offline.list(kind.as_deref())
}

#[tauri::command]
fn offline_clear_kind(state: State<'_, AppState>, kind: String) -> bool {
    state.offline.clear_kind(&kind)
}

#[tauri::command]
fn offline_get_usage(state: State<'_, AppState>) -> OfflineUsage {
    state.offline.get_usage()
}

#[tauri::command]
fn offline_set_cache_limit(state: State<'_, AppState>, kind: String, max_bytes: u64) -> bool {
    state.offline.set_cache_limit(&kind, max_bytes)
}

// =========================================================================
// Launcher & Server Settings UI Commands (called by desktop/ui/app.js)
// =========================================================================

#[tauri::command]
fn get_app_config(state: State<'_, AppState>) -> AppConfig {
    state
        .config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn save_app_config(state: State<'_, AppState>, mut config: AppConfig) -> Result<AppConfig, String> {
    for ep in &mut config.endpoints {
        ep.url = normalize_endpoint_url(&ep.url)?;
        if let Some(ref ip) = ep.preferred_ip {
            let trimmed = ip.trim();
            if trimmed.is_empty() {
                ep.preferred_ip = None;
            } else {
                ep.preferred_ip = Some(trimmed.to_string());
            }
        }
    }
    save_config(&state.config_path, &config)?;
    state.mpv.update_settings(config.mpv.clone());
    if let Ok(mut guard) = state.config.lock() {
        *guard = config.clone();
    }
    Ok(config)
}

#[tauri::command]
async fn probe_servers(state: State<'_, AppState>) -> Result<Vec<EndpointHealth>, String> {
    let cfg = state
        .config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    Ok(probe_all_endpoints(&cfg).await)
}

#[tauri::command]
async fn probe_single_server(
    state: State<'_, AppState>,
    endpoint: ServerEndpoint,
) -> Result<EndpointHealth, String> {
    let net = state
        .config
        .lock()
        .map(|g| g.network.clone())
        .unwrap_or_default();
    Ok(probe_endpoint(&endpoint, &net).await)
}

#[tauri::command]
async fn connect_best_server(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<EndpointHealth, String> {
    let cfg = state
        .config
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let results = probe_all_endpoints(&cfg).await;
    let best = select_best_endpoint(&results)
        .cloned()
        .ok_or_else(|| "所有已启用的服务器均无法连接，请检查网络或切换备用线路".to_string())?;
    navigate_to_server_url(&app, &state, &best.url, Some(best.endpoint_id.clone()))?;
    Ok(best)
}

#[tauri::command]
fn navigate_to_server(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    endpoint_id: Option<String>,
) -> Result<(), String> {
    let normalized = normalize_endpoint_url(&url)?;
    navigate_to_server_url(&app, &state, &normalized, endpoint_id)
}

fn navigate_to_server_url(
    app: &AppHandle,
    state: &State<'_, AppState>,
    normalized_url: &str,
    endpoint_id: Option<String>,
) -> Result<(), String> {
    let parsed = Url::parse(normalized_url).map_err(|e| format!("无效的 URL: {}", e))?;
    if let Ok(mut cfg) = state.config.lock() {
        if endpoint_id.is_some() {
            cfg.active_endpoint_id = endpoint_id;
            let _ = save_config(&state.config_path, &cfg);
        }
    }
    let Some(win) = app.get_webview_window("main") else {
        return Err("主窗口不存在".to_string());
    };
    hide_overlay_on_ui_thread(app, &state.overlay);
    win.navigate(parsed).map_err(|e| format!("页面跳转失败: {}", e))
}

#[tauri::command]
fn get_diagnostics(state: State<'_, AppState>) -> DesktopDiagnostics {
    DesktopDiagnostics {
        platform: current_platform_name().to_string(),
        arch: current_arch_name().to_string(),
        local_proxy_base_url: state.bridge.base_url().to_string(),
        mpv: state.mpv.status(),
        config_path: state.config_path.display().to_string(),
    }
}

fn collect_libmpv_search_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            // macOS .app bundle: Contents/MacOS/cinebox-desktop -> Contents/Frameworks/
            #[cfg(target_os = "macos")]
            if let Some(contents) = parent.parent() {
                dirs.push(contents.join("Frameworks"));
                dirs.push(contents.join("Resources"));
            }
            dirs.push(parent.to_path_buf());
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        dirs.push(res_dir);
    }
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/opt/homebrew/lib"));
        dirs.push(PathBuf::from("/usr/local/lib"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        dirs.push(cwd);
    }
    dirs
}

fn attach_overlay_handle(win: &tauri::WebviewWindow, overlay: &WindowOverlay) -> Option<i64> {
    let Ok(handle) = win.window_handle() else {
        return None;
    };
    match handle.as_raw() {
        RawWindowHandle::Win32(h) => {
            let parent_hwnd = h.hwnd.get();
            match overlay.attach_to_parent(parent_hwnd) {
                Ok(child_hwnd) => Some(child_hwnd as i64),
                Err(e) => {
                    tracing::warn!("Failed to attach Win32 libmpv overlay: {}", e);
                    None
                }
            }
        }
        #[cfg(target_os = "macos")]
        RawWindowHandle::AppKit(h) => {
            let parent_ns_view = h.ns_view.as_ptr() as isize;
            match overlay.attach_to_parent(parent_ns_view) {
                Ok(child_view) => Some(child_view as i64),
                Err(e) => {
                    tracing::warn!("Failed to attach macOS libmpv overlay: {}", e);
                    None
                }
            }
        }
        _ => None,
    }
}

fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "cinebox_desktop=info".into()),
        )
        .try_init();

    tauri::Builder::default()
        .setup(|app| {
            let app_config_dir = app.path().app_config_dir().ok();
            let config_path = default_config_path(app_config_dir);
            let config = load_config(&config_path);

            let bridge = tauri::async_runtime::block_on(LocalBridge::start())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let offline_dir = config_path
                .parent()
                .map(|p| p.join("offline"))
                .unwrap_or_else(|| PathBuf::from("offline"));
            let offline = Arc::new(OfflineStore::new(offline_dir, bridge.base_url().to_string()));
            bridge.set_offline_store(Arc::clone(&offline));

            let search_dirs = collect_libmpv_search_dirs(app.handle());
            let mpv = Arc::new(MpvEngine::new(search_dirs, config.mpv.clone()));
            let overlay = Arc::new(WindowOverlay::new());
            let mini_window = Arc::new(MiniWindowController::new());
            let updater = Arc::new(DesktopUpdater::new());

            #[cfg(target_os = "macos")]
            if let Ok(menu) = tauri::menu::Menu::default(app.handle()) {
                let _ = app.set_menu(menu);
            }

            let init_script = BRIDGE_INIT_SCRIPT_TEMPLATE
                .replace("__LOCAL_PROXY_BASE_URL__", bridge.base_url())
                .replace("__APP_VERSION__", env!("CARGO_PKG_VERSION"))
                .replace("__APP_PLATFORM__", current_platform_name())
                .replace("__APP_ARCH__", current_arch_name());

            let builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("CineBox Desktop")
            .inner_size(1280.0, 800.0)
            .min_inner_size(960.0, 600.0)
            .center()
            .initialization_script(&init_script);

            #[cfg(any(target_os = "windows", target_os = "macos"))]
            let builder = builder.transparent(true);

            let win = builder.build()?;
            let launcher_url = win
                .url()
                .unwrap_or_else(|_| Url::parse("tauri://localhost/index.html").unwrap());

            let wid = attach_overlay_handle(&win, &overlay);
            mpv.set_wid(wid);
            #[cfg(target_os = "macos")]
            mpv.set_macos_overlay(Arc::clone(&overlay));

            // Keep the Win32 libmpv underlay locked in screen coordinates & Z-order directly behind
            // the main transparent WebView2 window across drags, resizes, minimize/restore, focus
            // changes, and window close.
            let overlay_for_events = Arc::clone(&overlay);
            let mpv_for_events = Arc::clone(&mpv);
            win.on_window_event(move |event| match event {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                    overlay_for_events.sync_to_parent(false);
                }
                tauri::WindowEvent::Resized(size) => {
                    if size.width == 0 || size.height == 0 {
                        overlay_for_events.suspend();
                    } else {
                        overlay_for_events.sync_to_parent(false);
                    }
                }
                tauri::WindowEvent::Focused(true) => {
                    overlay_for_events.sync_to_parent(true);
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    overlay_for_events.hide();
                }
                tauri::WindowEvent::Destroyed => {
                    overlay_for_events.destroy();
                    let _ = mpv_for_events.stop();
                }
                _ => {}
            });

            let app_handle = app.handle().clone();
            mpv.set_event_sink(Arc::new(move |ev| {
                if let Some(w) = app_handle.get_webview_window("main") {
                    if let Ok(json) = serde_json::to_string(&ev) {
                        let js = format!(
                            "window.__CINEBOX_DESKTOP_DISPATCH__&&window.__CINEBOX_DESKTOP_DISPATCH__({});",
                            json
                        );
                        let _ = w.eval(&js);
                    }
                }
            }));

            let offline_app_handle = app.handle().clone();
            offline.set_event_sink(Arc::new(move |ev| {
                if let Some(w) = offline_app_handle.get_webview_window("main") {
                    if let Ok(json) = serde_json::to_string(&ev) {
                        let js = format!(
                            "window.__CINEBOX_DESKTOP_OFFLINE_DISPATCH__&&window.__CINEBOX_DESKTOP_OFFLINE_DISPATCH__({});",
                            json
                        );
                        let _ = w.eval(&js);
                    }
                }
            }));

            app.manage(AppState {
                config_path,
                config: Mutex::new(config),
                bridge,
                offline,
                mpv,
                overlay,
                mini_window,
                updater,
                launcher_url,
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bridge_register_rule,
            mpv_load,
            mpv_stop,
            mpv_play,
            mpv_pause,
            mpv_seek,
            mpv_set_volume,
            mpv_set_muted,
            mpv_set_rate,
            mpv_set_fit_mode,
            mpv_select_audio,
            mpv_select_sub,
            mpv_add_sub,
            mpv_set_bounds,
            window_set_mini_mode,
            window_set_always_on_top,
            window_start_dragging,
            window_start_resize_dragging,
            open_server_settings,
            updater_start_download,
            updater_cancel_download,
            updater_install_and_restart,
            updater_open_external_url,
            live_cookie_open,
            live_cookie_read,
            live_cookie_close,
            offline_download,
            offline_cancel,
            offline_remove,
            offline_get,
            offline_list,
            offline_clear_kind,
            offline_get_usage,
            offline_set_cache_limit,
            get_app_config,
            save_app_config,
            probe_servers,
            probe_single_server,
            connect_best_server,
            navigate_to_server,
            get_diagnostics,
        ])
        .run(app_context())
        .expect("error while running CineBox Desktop");
}

#[cfg(test)]
mod acl_tests {
    use tauri::ipc::Origin;
    use url::Url;

    const REMOTE_BRIDGE_COMMANDS: &[&str] = &[
        "bridge_register_rule",
        "mpv_load",
        "mpv_stop",
        "mpv_play",
        "mpv_pause",
        "mpv_seek",
        "mpv_set_volume",
        "mpv_set_muted",
        "mpv_set_rate",
        "mpv_set_fit_mode",
        "mpv_select_audio",
        "mpv_select_sub",
        "mpv_add_sub",
        "mpv_set_bounds",
        "window_set_mini_mode",
        "window_set_always_on_top",
        "window_start_dragging",
        "window_start_resize_dragging",
        "open_server_settings",
        "updater_start_download",
        "updater_cancel_download",
        "updater_install_and_restart",
        "updater_open_external_url",
        "live_cookie_open",
        "live_cookie_read",
        "live_cookie_close",
        "offline_download",
        "offline_cancel",
        "offline_remove",
        "offline_get",
        "offline_list",
        "offline_clear_kind",
        "offline_get_usage",
        "offline_set_cache_limit",
    ];

    const LOCAL_ONLY_LAUNCHER_COMMANDS: &[&str] = &[
        "get_app_config",
        "save_app_config",
        "probe_servers",
        "probe_single_server",
        "connect_best_server",
        "navigate_to_server",
        "get_diagnostics",
    ];

    #[test]
    fn acl_allows_remote_bridge_commands_and_restricts_launcher_commands_to_local() {
        let mut ctx = super::app_context();
        let authority = ctx.runtime_authority_mut();

        assert!(
            authority
                .resolve_access("nonexistent_command", "main", "main", &Origin::Local)
                .is_none(),
            "unregistered commands must not be allowed by ACL"
        );

        let remote_urls = [
            "https://cinebox.example.com/play/123?ep=1#top",
            "https://cinebox.example.com:8443/play/123",
            "http://192.168.1.100:3000/play/123",
            "http://100.64.0.10/play/123",
            "http://[::1]:3000/play/123",
            "https://[2001:db8::1]:8443/",
        ];

        for raw_url in remote_urls {
            let origin = Origin::Remote {
                url: Url::parse(raw_url).unwrap(),
            };
            for cmd in REMOTE_BRIDGE_COMMANDS {
                assert!(
                    authority
                        .resolve_access(cmd, "main", "main", &origin)
                        .is_some(),
                    "remote origin {raw_url} must be allowed to invoke {cmd}"
                );
            }
            for cmd in LOCAL_ONLY_LAUNCHER_COMMANDS {
                assert!(
                    authority
                        .resolve_access(cmd, "main", "main", &origin)
                        .is_none(),
                    "remote origin {raw_url} must NOT be allowed to invoke local-only command {cmd}"
                );
            }
        }

        for cmd in REMOTE_BRIDGE_COMMANDS
            .iter()
            .chain(LOCAL_ONLY_LAUNCHER_COMMANDS.iter())
        {
            assert!(
                authority
                    .resolve_access(cmd, "main", "main", &Origin::Local)
                    .is_some(),
                "local launcher origin must be allowed to invoke {cmd}"
            );
        }
    }
}
