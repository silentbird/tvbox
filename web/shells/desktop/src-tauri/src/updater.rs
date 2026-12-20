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
                            message: Some("新版已下载完成，点击「立即重启更新」即可静默升级".to_string()),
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
                message: Some("正在静默更新并自动重启客户端…".to_string()),
            },
        );

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;

            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let pid = std::process::id();
            let current_exe = std::env::current_exe()
                .map(|p| p.display().to_string())
                .unwrap_or_default();
            let script = build_windows_silent_update_script(
                pid,
                &path.display().to_string(),
                &current_exe,
            );
            let encoded = encode_powershell_utf16le_base64(&script);

            Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-EncodedCommand",
                    &encoded,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("启动静默更新进程失败: {}", e))?;

            let app_handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(220));
                app_handle.exit(0);
            });

            Ok(())
        }

        #[cfg(target_os = "macos")]
        {
            let pid = std::process::id();
            let current_app = resolve_macos_running_app_bundle()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| "/Applications/CineBox Desktop.app".to_string());
            let script = build_macos_silent_update_script(
                pid,
                &path.display().to_string(),
                &current_app,
            );

            Command::new("/bin/sh")
                .args(["-c", &script])
                .spawn()
                .map_err(|e| format!("启动 macOS 自动更新进程失败: {}", e))?;

            let app_handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(220));
                app_handle.exit(0);
            });

            Ok(())
        }

        #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
        {
            let _ = &path;
            Err("当前平台暂不支持自动安装更新包".to_string())
        }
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
    let lower = safe.to_ascii_lowercase();
    if safe.is_empty() {
        #[cfg(target_os = "macos")]
        return "CineBox-Desktop-macOS.dmg".to_string();
        #[cfg(not(target_os = "macos"))]
        return "CineBox-Desktop-Setup.exe".to_string();
    }
    if lower.ends_with(".exe") || lower.ends_with(".dmg") || lower.ends_with(".zip") {
        safe
    } else {
        #[cfg(target_os = "macos")]
        return format!("{}.dmg", safe);
        #[cfg(not(target_os = "macos"))]
        return format!("{}.exe", safe);
    }
}

#[cfg(target_os = "macos")]
fn resolve_macos_running_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for ancestor in exe.ancestors() {
        if ancestor
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

fn escape_sh_single_quoted(raw: &str) -> String {
    raw.replace('\'', "'\\''")
}

/// Build a detached POSIX shell script for macOS that waits for the current app PID to exit,
/// silently mounts the downloaded `.dmg`, replaces the existing `.app` bundle via `ditto`
/// (clearing quarantine flags), cleans up the temp DMG, and relaunches CineBox Desktop.
/// Falls back to `open "$DMG"` if the target Applications directory is not writable.
pub fn build_macos_silent_update_script(
    pid: u32,
    dmg_path: &str,
    target_app_path: &str,
) -> String {
    let dmg = escape_sh_single_quoted(dmg_path);
    let target_app = escape_sh_single_quoted(target_app_path);
    format!(
        r#"PID={pid}
DMG='{dmg}'
TARGET_APP='{target_app}'

i=0
while kill -0 "$PID" 2>/dev/null && [ $i -lt 40 ]; do
  sleep 0.25
  i=$((i + 1))
done
sleep 0.3

MNT=$(mktemp -d /tmp/cinebox-update.XXXXXX)
if hdiutil attach -nobrowse -quiet -mountpoint "$MNT" "$DMG"; then
  SRC_APP=$(find "$MNT" -maxdepth 2 -name "*.app" -type d | head -n 1)
  PARENT_DIR=$(dirname "$TARGET_APP")
  if [ -n "$SRC_APP" ] && [ -w "$PARENT_DIR" ] && [ "${{TARGET_APP#/Volumes/}}" = "$TARGET_APP" ]; then
    rm -rf "$TARGET_APP"
    ditto "$SRC_APP" "$TARGET_APP"
    xattr -cr "$TARGET_APP" 2>/dev/null || true
    hdiutil detach -quiet "$MNT" 2>/dev/null || true
    rmdir "$MNT" 2>/dev/null || true
    rm -f "$DMG" 2>/dev/null || true
    open -n "$TARGET_APP"
    exit 0
  fi
  hdiutil detach -quiet "$MNT" 2>/dev/null || true
  rmdir "$MNT" 2>/dev/null || true
fi
open "$DMG"
"#
    )
}

fn escape_ps_single_quoted(raw: &str) -> String {
    raw.replace('\'', "''")
}

/// Build a detached Windows PowerShell script that waits for the current app PID to exit,
/// runs the NSIS installer silently (`/S`) with zero interactive wizard clicks, cleans up
/// the temp installer, and automatically relaunches the updated CineBox Desktop executable.
pub fn build_windows_silent_update_script(
    pid: u32,
    installer_path: &str,
    current_exe_path: &str,
) -> String {
    let installer = escape_ps_single_quoted(installer_path);
    let current_exe = escape_ps_single_quoted(current_exe_path);
    format!(
        r#"$ErrorActionPreference = 'SilentlyContinue'
$waitPid = {pid}
$installer = '{installer}'
$currentExe = '{current_exe}'
$beforeWrite = if ($currentExe -and (Test-Path -LiteralPath $currentExe)) {{ (Get-Item -LiteralPath $currentExe).LastWriteTimeUtc }} else {{ [DateTime]::MinValue }}

try {{ Wait-Process -Id $waitPid -Timeout 15 -ErrorAction SilentlyContinue }} catch {{}}
Start-Sleep -Milliseconds 400

$proc = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
$exitCode = if ($proc) {{ $proc.ExitCode }} else {{ 1 }}

if ($exitCode -ne 0) {{
  Start-Process -FilePath $installer
  exit $exitCode
}}

Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue

$targetExe = $null
if ($currentExe -and (Test-Path -LiteralPath $currentExe) -and ((Get-Item -LiteralPath $currentExe).LastWriteTimeUtc -gt $beforeWrite)) {{
  $targetExe = $currentExe
}}

if (-not $targetExe) {{
  $regPaths = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CineBox Desktop',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CineBox Desktop'
  )
  foreach ($rp in $regPaths) {{
    $item = Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue
    if ($item -and $item.InstallLocation) {{
      foreach ($name in @('cinebox-desktop.exe', 'CineBox Desktop.exe')) {{
        $cand = Join-Path $item.InstallLocation $name
        if (Test-Path -LiteralPath $cand) {{ $targetExe = $cand; break }}
      }}
      if ($targetExe) {{ break }}
    }}
  }}
}}

if (-not $targetExe) {{
  foreach ($fb in @(
    (Join-Path $env:LOCALAPPDATA 'CineBox Desktop\cinebox-desktop.exe'),
    (Join-Path $env:LOCALAPPDATA 'CineBox Desktop\CineBox Desktop.exe'),
    $currentExe
  )) {{
    if ($fb -and (Test-Path -LiteralPath $fb)) {{ $targetExe = $fb; break }}
  }}
}}

if ($targetExe) {{
  Start-Sleep -Milliseconds 250
  Start-Process -FilePath $targetExe
}}
"#
    )
}

/// Encode a UTF-8 script string as UTF-16LE standard Base64 for PowerShell `-EncodedCommand`.
pub fn encode_powershell_utf16le_base64(script: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{
        build_macos_silent_update_script, build_windows_silent_update_script,
        encode_powershell_utf16le_base64, sanitize_installer_name,
    };

    #[test]
    fn sanitize_file_name_works() {
        assert_eq!(
            sanitize_installer_name(Some("CineBox-Desktop-v1.0.28-Windows-x64-Setup.exe")),
            "CineBox-Desktop-v1.0.28-Windows-x64-Setup.exe"
        );
        assert_eq!(
            sanitize_installer_name(Some("CineBox-Desktop-v1.0.28-macOS-arm64.dmg")),
            "CineBox-Desktop-v1.0.28-macOS-arm64.dmg"
        );
        #[cfg(target_os = "macos")]
        {
            assert_eq!(sanitize_installer_name(Some("../evil/name")), "name.dmg");
            assert_eq!(sanitize_installer_name(None), "CineBox-Desktop-macOS.dmg");
        }
        #[cfg(not(target_os = "macos"))]
        {
            assert_eq!(sanitize_installer_name(Some("../evil/name")), "name.exe");
            assert_eq!(sanitize_installer_name(None), "CineBox-Desktop-Setup.exe");
        }
    }

    #[test]
    fn macos_silent_update_script_mounts_dmg_and_replaces_app() {
        let script = build_macos_silent_update_script(
            9001,
            "/tmp/O'Brien/CineBox.dmg",
            "/Applications/CineBox Desktop.app",
        );
        assert!(script.contains("PID=9001"));
        assert!(script.contains("/tmp/O'\\''Brien/CineBox.dmg"));
        assert!(script.contains("hdiutil attach -nobrowse -quiet"));
        assert!(script.contains("ditto \"$SRC_APP\" \"$TARGET_APP\""));
        assert!(script.contains("open -n \"$TARGET_APP\""));
    }

    #[test]
    fn encodes_utf16le_base64_for_powershell_encoded_command() {
        // "hi" -> [0x68, 0x00, 0x69, 0x00] -> "aABpAA=="
        assert_eq!(encode_powershell_utf16le_base64("hi"), "aABpAA==");
        assert_eq!(encode_powershell_utf16le_base64("A"), "QQA=");
        assert_eq!(encode_powershell_utf16le_base64("ABC"), "QQBCAEMA");
    }

    #[test]
    fn silent_update_script_escapes_quotes_and_uses_nsis_silent_flag() {
        let script = build_windows_silent_update_script(
            4242,
            r"C:\Users\O'Brien\AppData\Local\Temp\CineBox-Setup.exe",
            r"C:\Users\飞\AppData\Local\CineBox Desktop\cinebox-desktop.exe",
        );
        assert!(script.contains("$waitPid = 4242"));
        assert!(script.contains("C:\\Users\\O''Brien\\AppData\\Local\\Temp\\CineBox-Setup.exe"));
        assert!(script.contains("-ArgumentList '/S' -Wait -PassThru"));
        assert!(script.contains("Start-Process -FilePath $targetExe"));
    }
}
