use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

pub const COOKIE_LOGIN_WINDOW_LABEL_PREFIX: &str = "live-cookie-login";

static LOGIN_WINDOW_SEQ: AtomicU64 = AtomicU64::new(0);
static ACTIVE_LOGIN_LABEL: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn active_label_slot() -> &'static Mutex<Option<String>> {
    ACTIVE_LOGIN_LABEL.get_or_init(|| Mutex::new(None))
}

fn next_login_window_label() -> String {
    let seq = LOGIN_WINDOW_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    format!("{COOKIE_LOGIN_WINDOW_LABEL_PREFIX}-{seq}")
}

fn get_active_label() -> Option<String> {
    active_label_slot().lock().ok().and_then(|g| g.clone())
}

fn set_active_label(label: Option<String>) -> Option<String> {
    if let Ok(mut guard) = active_label_slot().lock() {
        std::mem::replace(&mut *guard, label)
    } else {
        None
    }
}

struct PlatformLoginSpec {
    title: &'static str,
    login_url: &'static str,
    cookie_urls: &'static [&'static str],
    auth_cookie_names: &'static [&'static str],
}

fn resolve_platform_spec(platform: &str) -> Result<PlatformLoginSpec, String> {
    match platform.trim().to_ascii_lowercase().as_str() {
        "bilibili" => Ok(PlatformLoginSpec {
            title: "登录哔哩哔哩 — 登录后将自动同步 Cookie",
            login_url: "https://passport.bilibili.com/login",
            cookie_urls: &[
                "https://live.bilibili.com/",
                "https://www.bilibili.com/",
                "https://api.bilibili.com/",
            ],
            auth_cookie_names: &["SESSDATA"],
        }),
        "douyin" => Ok(PlatformLoginSpec {
            title: "登录抖音直播 — 登录后将自动同步 Cookie",
            login_url: "https://live.douyin.com/",
            cookie_urls: &["https://live.douyin.com/", "https://www.douyin.com/"],
            auth_cookie_names: &["sessionid", "sessionid_ss", "sid_tt"],
        }),
        other => Err(format!("不支持的登录平台: {other}")),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieReadResult {
    pub window_open: bool,
    pub authenticated: bool,
    pub cookie: String,
    pub cookie_count: usize,
}

pub fn open_login_window(app: &AppHandle, platform: &str) -> Result<(), String> {
    let spec = resolve_platform_spec(platform)?;
    let login_url = Url::parse(spec.login_url).map_err(|e| format!("无效登录地址: {e}"))?;

    if let Some(prev_label) = set_active_label(None) {
        if let Some(existing) = app.get_webview_window(&prev_label) {
            let _ = existing.destroy();
        }
    }

    let label = next_login_window_label();

    // 独立原生 WebView2 登录窗：
    // 1. 必须在非主线程（async command / spawn_blocking）中 build，避免 Windows WebView2
    //    在主线程 IPC 回调内同步创建控制器导致死锁白屏；
    // 2. 不注入 bridge_init.js，且使用无痕会话（incognito）避免读到旧的过期登录 Cookie；
    // 3. 每次打开使用递增唯一 label，避免旧窗口异步销毁尚未完成时触发重复 label 报错。
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(login_url))
        .title(spec.title)
        .inner_size(1040.0, 740.0)
        .min_inner_size(760.0, 560.0)
        .center()
        .prevent_overflow()
        .resizable(true)
        .focused(true)
        .incognito(true);

    builder
        .build()
        .map_err(|e| format!("无法打开原生登录窗口: {e}"))?;

    set_active_label(Some(label));
    Ok(())
}

pub fn read_login_cookies(app: &AppHandle, platform: &str) -> Result<CookieReadResult, String> {
    let spec = resolve_platform_spec(platform)?;
    let Some(label) = get_active_label() else {
        return Ok(CookieReadResult {
            window_open: false,
            authenticated: false,
            cookie: String::new(),
            cookie_count: 0,
        });
    };
    let Some(win) = app.get_webview_window(&label) else {
        set_active_label(None);
        return Ok(CookieReadResult {
            window_open: false,
            authenticated: false,
            cookie: String::new(),
            cookie_count: 0,
        });
    };

    let mut ordered_keys: Vec<String> = Vec::new();
    let mut cookie_map: HashMap<String, String> = HashMap::new();

    for raw_url in spec.cookie_urls {
        let Ok(url) = Url::parse(raw_url) else {
            continue;
        };
        let list = win
            .cookies_for_url(url)
            .map_err(|e| format!("读取 WebView Cookie 失败: {e}"))?;
        for c in list {
            let name = c.name().trim();
            let value = c.value().trim();
            if name.is_empty() || value.is_empty() {
                continue;
            }
            if !cookie_map.contains_key(name) {
                ordered_keys.push(name.to_string());
            }
            cookie_map.insert(name.to_string(), value.to_string());
        }
    }

    let authenticated = spec.auth_cookie_names.iter().any(|key| {
        cookie_map
            .get(*key)
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    });

    let cookie = ordered_keys
        .iter()
        .filter_map(|k| cookie_map.get(k).map(|v| format!("{k}={v}")))
        .collect::<Vec<_>>()
        .join("; ");

    Ok(CookieReadResult {
        window_open: true,
        authenticated,
        cookie,
        cookie_count: cookie_map.len(),
    })
}

pub fn close_login_window(app: &AppHandle) -> Result<bool, String> {
    if let Some(label) = set_active_label(None) {
        if let Some(win) = app.get_webview_window(&label) {
            win.destroy().map_err(|e| format!("关闭登录窗口失败: {e}"))?;
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_supported_platforms_and_rejects_unknown() {
        let bili = resolve_platform_spec("bilibili").expect("bilibili spec");
        assert!(bili.login_url.contains("bilibili.com"));
        assert!(bili.auth_cookie_names.contains(&"SESSDATA"));

        let dy = resolve_platform_spec("DouYin").expect("douyin spec");
        assert!(dy.login_url.contains("live.douyin.com"));
        assert!(dy.auth_cookie_names.contains(&"sessionid"));

        assert!(resolve_platform_spec("unknown").is_err());
    }

    #[test]
    fn generates_unique_login_window_labels() {
        let a = next_login_window_label();
        let b = next_login_window_label();
        assert_ne!(a, b);
        assert!(a.starts_with(COOKIE_LOGIN_WINDOW_LABEL_PREFIX));
        assert!(b.starts_with(COOKIE_LOGIN_WINDOW_LABEL_PREFIX));
    }
}
