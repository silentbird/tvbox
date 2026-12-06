use futures_util::StreamExt;
use serde::Serialize;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterEvent {
    pub status: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub speed_bps: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

pub struct DesktopUpdater {
    cancel_flag: Arc<AtomicBool>,
    generation: Arc<AtomicU64>,
    downloaded_path: Arc<Mutex<Option<PathBuf>>>,
}

impl DesktopUpdater {
    pub fn new() -> Self {
        Self {
            cancel_flag: Arc::new(AtomicBool::new(false)),
            generation: Arc::new(AtomicU64::new(0)),
            downloaded_path: Arc::new(Mutex::new(None)),
        }
    }

    pub fn start_download(&self, app: AppHandle, url: String, file_name: Option<String>) -> Result<(), String> {
        let clean_url = url.trim().to_string();
        if clean_url.is_empty() {
            return Err("下载地址为空".to_string());
        }

        // Cancel any previous in-flight download and bump generation token
        self.cancel_flag.store(true, Ordering::SeqCst);
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.cancel_flag.store(false, Ordering::SeqCst);

        if let Ok(mut guard) = self.downloaded_path.lock() {
            *guard = None;
        }

        let safe_name = sanitize_installer_name(file_name.as_deref());
        let cancel_flag = Arc::clone(&self.cancel_flag);
        let generation = Arc::clone(&self.generation);
        let downloaded_path = Arc::clone(&self.downloaded_path);

        emit_updater_event(
            &app,
            UpdaterEvent {
                status: "downloading".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0,
                speed_bps: 0,
                file_path: None,
                message: Some("正在连接下载服务器…".to_string()),
            },
        );

        tauri::async_runtime::spawn(async move {
            let result = run_download(
                &app,
                &clean_url,
                &safe_name,
                gen,
                &cancel_flag,
                &generation,
            )
            .await;

            // Ignore stale task results if a newer download superseded it
            if generation.load(Ordering::SeqCst) != gen {
                return;
            }

            match result {
                Ok(Some((final_path, bytes))) => {
                    if let Ok(mut guard) = downloaded_path.lock() {
                        *guard = Some(final_path.clone());
                    }
                    emit_updater_event(
                        &app,
                        UpdaterEvent {
                            status: "downloaded".to_string(),
                            downloaded_bytes: bytes,
                            total_bytes: bytes,
                            percent: 100,
                            speed_bps: 0,
                            file_path: Some(final_path.display().to_string()),
                            message: Some("安装程序下载完成，准备重启安装".to_string()),
                        },
                    );
                }
                Ok(None) => {
                    // Cancelled cleanly
                }
                Err(err) => {
                    emit_updater_event(
                        &app,
                        UpdaterEvent {
                            status: "error".to_string(),
                            downloaded_bytes: 0,
                            total_bytes: 0,
                            percent: 0,
                            speed_bps: 0,
                            file_path: None,
                            message: Some(err),
                        },
                    );
                }
            }
        });

        Ok(())
    }

    pub fn cancel_download(&self, app: &AppHandle) {
        self.cancel_flag.store(true, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        emit_updater_event(
            app,
            UpdaterEvent {
                status: "cancelled".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0,
                speed_bps: 0,
                file_path: None,
                message: Some("已取消下载".to_string()),
            },
        );
    }

    pub fn install_and_restart(&self, app: &AppHandle) -> Result<(), String> {
        let path = self
            .downloaded_path
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| "尚未找到已下载的安装程序，请重新下载".to_string())?;

        if !path.exists() {
            return Err("安装程序文件不存在，请重新下载".to_string());
        }

        emit_updater_event(
            app,
            UpdaterEvent {
                status: "installing".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 100,
                speed_bps: 0,
                file_path: Some(path.display().to_string()),
                message: Some("正在启动安装程序并重启客户端…".to_string()),
            },
        );

        #[cfg(target_os = "windows")]
        {
            Command::new(&path)
                .spawn()
                .map_err(|e| format!("启动安装程序失败: {}", e))?;
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = &path;
            return Err("自动运行 .exe 安装程序仅支持 Windows 平台".to_string());
        }

        let app_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(350));
            app_handle.exit(0);
        });

        Ok(())
    }
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let clean = url.trim();
    if clean.is_empty() {
        return Err("URL 为空".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", clean])
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {}", e))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {}", e))?;
        return Ok(());
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {}", e))?;
        Ok(())
    }
}

async fn run_download(
    app: &AppHandle,
    url: &str,
    safe_name: &str,
    gen: u64,
    cancel_flag: &AtomicBool,
    generation: &AtomicU64,
) -> Result<Option<(PathBuf, u64)>, String> {
    let updates_dir = std::env::temp_dir().join("cinebox-updates");
    fs::create_dir_all(&updates_dir).map_err(|e| format!("创建临时更新目录失败: {}", e))?;

    if let Ok(entries) = fs::read_dir(&updates_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                let _ = fs::remove_file(p);
            }
        }
    }

    let part_path = updates_dir.join(format!("{}.part", safe_name));
    let final_path = updates_dir.join(safe_name);

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .user_agent(format!("CineBox-Desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))?;

    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("连接下载服务器失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("下载请求失败 (HTTP {})", resp.status().as_u16()));
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let mut file = File::create(&part_path).map_err(|e| format!("创建临时安装包失败: {}", e))?;

    let mut stream = resp.bytes_stream();
    let mut downloaded_bytes: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_sample_bytes: u64 = 0;

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) || generation.load(Ordering::SeqCst) != gen {
            drop(file);
            let _ = fs::remove_file(&part_path);
            return Ok(None);
        }

        let chunk = chunk_res.map_err(|e| {
            let _ = fs::remove_file(&part_path);
            format!("下载流中断: {}", e)
        })?;

        file.write_all(&chunk).map_err(|e| {
            let _ = fs::remove_file(&part_path);
            format!("写入磁盘失败: {}", e)
        })?;
        downloaded_bytes += chunk.len() as u64;

        let elapsed = last_emit.elapsed();
        if elapsed >= Duration::from_millis(250) {
            let delta = downloaded_bytes.saturating_sub(last_sample_bytes);
            let secs = elapsed.as_secs_f64().max(0.05);
            let speed_bps = (delta as f64 / secs) as u64;
            let pct = if total_bytes > 0 {
                ((downloaded_bytes.saturating_mul(100)) / total_bytes).min(99) as u8
            } else {
                0
            };
            last_emit = Instant::now();
            last_sample_bytes = downloaded_bytes;

            emit_updater_event(
                app,
                UpdaterEvent {
                    status: "downloading".to_string(),
                    downloaded_bytes,
                    total_bytes,
                    percent: pct,
                    speed_bps,
                    file_path: None,
                    message: None,
                },
            );
        }
    }

    file.flush().map_err(|e| format!("刷新安装包文件失败: {}", e))?;
    drop(file);

    if downloaded_bytes == 0 {
        let _ = fs::remove_file(&part_path);
        return Err("下载的文件为空，请切换加速镜像重试".to_string());
    }

    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part_path, &final_path).map_err(|e| format!("保存安装包失败: {}", e))?;

    Ok(Some((final_path, downloaded_bytes)))
}

fn emit_updater_event(app: &AppHandle, event: UpdaterEvent) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(json) = serde_json::to_string(&event) {
            let js = format!(
                "window.__CINEBOX_DESKTOP_UPDATER_DISPATCH__&&window.__CINEBOX_DESKTOP_UPDATER_DISPATCH__({});",
                json
            );
            let _ = win.eval(&js);
        }
    }
}

pub fn sanitize_installer_name(raw: Option<&str>) -> String {
    let base = raw
        .and_then(|s| s.rsplit('/').next())
        .map(str::trim)
        .unwrap_or("");
    let safe: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() {
        "CineBox-Desktop-Setup.exe".to_string()
    } else if safe.to_ascii_lowercase().ends_with(".exe") {
        safe
    } else {
        format!("{}.exe", safe)
    }
}

#[cfg(test)]
mod tests {
    use super::sanitize_installer_name;

    #[test]
    fn sanitize_file_name_works() {
        assert_eq!(
            sanitize_installer_name(Some("CineBox-Desktop-v1.0.28-Windows-x64-Setup.exe")),
            "CineBox-Desktop-v1.0.28-Windows-x64-Setup.exe"
        );
        assert_eq!(
            sanitize_installer_name(Some("../evil/name")),
            "name.exe"
        );
        assert_eq!(
            sanitize_installer_name(None),
            "CineBox-Desktop-Setup.exe"
        );
    }
}
