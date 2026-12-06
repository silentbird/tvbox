use serde::Serialize;
use std::collections::HashMap;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

pub const COOKIE_LOGIN_WINDOW_LABEL: &str = "live-cookie-login";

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

    if let Some(existing) = app.get_webview_window(COOKIE_LOGIN_WINDOW_LABEL) {
        let _ = existing.close();
    }

    // 独立原生 WebView2 登录窗：不注入 bridge_init.js，仅加载官方登录页面
    let builder = WebviewWindowBuilder::new(
        app,
        COOKIE_LOGIN_WINDOW_LABEL,
        WebviewUrl::External(login_url),
    )
    .title(spec.title)
    .inner_size(1040.0, 740.0)
    .min_inner_size(760.0, 560.0)
    .center()
    .resizable(true)
    .focused(true);

    builder
        .build()
        .map_err(|e| format!("无法打开原生登录窗口: {e}"))?;
    Ok(())
}

pub fn read_login_cookies(app: &AppHandle, platform: &str) -> Result<CookieReadResult, String> {
    let spec = resolve_platform_spec(platform)?;
    let Some(win) = app.get_webview_window(COOKIE_LOGIN_WINDOW_LABEL) else {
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
    if let Some(win) = app.get_webview_window(COOKIE_LOGIN_WINDOW_LABEL) {
        win.close().map_err(|e| format!("关闭登录窗口失败: {e}"))?;
        return Ok(true);
    }
    Ok(false)
}
