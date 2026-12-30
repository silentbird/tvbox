use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

const DEFAULT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineMediaRecord {
    pub id: String,
    pub kind: String,
    pub file_name: String,
    pub mime_type: String,
    pub bytes: u64,
    pub created_at: u64,
    pub accessed_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineMediaItem {
    pub id: String,
    pub kind: String,
    pub bytes: u64,
    pub mime_type: String,
    pub local_url: String,
    pub created_at: u64,
    pub accessed_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDownloadRequest {
    pub id: String,
    pub kind: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub meta: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDownloadResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineEvent {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineKindUsage {
    pub count: usize,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineUsage {
    pub total_bytes: u64,
    pub by_kind: HashMap<String, OfflineKindUsage>,
}

#[derive(Debug, Clone)]
pub struct ResolvedLocalFile {
    pub path: PathBuf,
    pub mime_type: String,
    pub bytes: u64,
}

pub type OfflineEventSink = Arc<dyn Fn(OfflineEvent) + Send + Sync>;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn sanitize_id(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .take(128)
        .collect()
}

fn infer_extension(url: &str, file_name: Option<&str>, mime_type: Option<&str>) -> String {
    if let Some(name) = file_name {
        if let Some((_, ext)) = name.rsplit_once('.') {
            let low = ext.to_ascii_lowercase();
            if !low.is_empty() && low.len() <= 6 && low.chars().all(|c| c.is_ascii_alphanumeric()) {
                return low;
            }
        }
    }
    if let Some(mt) = mime_type {
        let low = mt.to_ascii_lowercase();
        if low.contains("flac") {
            return "flac".into();
        }
        if low.contains("wav") {
            return "wav".into();
        }
        if low.contains("ogg") {
            return "ogg".into();
        }
        if low.contains("mp4") || low.contains("m4a") || low.contains("aac") {
            return "m4a".into();
        }
        if low.contains("mpeg") || low.contains("mp3") {
            return "mp3".into();
        }
        if low.contains("matroska") {
            return "mkv".into();
        }
    }
    if let Ok(parsed) = Url::parse(url) {
        if let Some((_, ext)) = parsed.path().rsplit_once('.') {
            let low = ext.to_ascii_lowercase();
            if !low.is_empty() && low.len() <= 6 && low.chars().all(|c| c.is_ascii_alphanumeric()) {
                return low;
            }
        }
    }
    "bin".into()
}

fn infer_mime_type(ext: &str, fallback: Option<&str>) -> String {
    if let Some(fb) = fallback {
        let clean = fb.split(';').next().unwrap_or("").trim();
        if !clean.is_empty() && clean != "application/octet-stream" {
            return clean.to_string();
        }
    }
    match ext.to_ascii_lowercase().as_str() {
        "flac" => "audio/flac",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "mkv" => "video/x-matroska",
        "ts" => "video/mp2t",
        "m3u8" => "application/vnd.apple.mpegurl",
        _ => "application/octet-stream",
    }
    .to_string()
}

pub struct OfflineStore {
    root_dir: PathBuf,
    manifest_path: PathBuf,
    proxy_base_url: String,
    client: reqwest::Client,
    records: RwLock<HashMap<String, OfflineMediaRecord>>,
    kind_limits: RwLock<HashMap<String, u64>>,
    cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    event_sink: RwLock<Option<OfflineEventSink>>,
}

impl OfflineStore {
    pub fn new(root_dir: PathBuf, proxy_base_url: String) -> Self {
        let _ = fs::create_dir_all(&root_dir);
        let manifest_path = root_dir.join("manifest.json");
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .danger_accept_invalid_certs(true)
            .redirect(reqwest::redirect::Policy::limited(8))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let mut limits = HashMap::new();
        limits.insert("music_cache".to_string(), 300 * 1024 * 1024);

        let store = Self {
            root_dir,
            manifest_path,
            proxy_base_url: proxy_base_url.trim_end_matches('/').to_string(),
            client,
            records: RwLock::new(HashMap::new()),
            kind_limits: RwLock::new(limits),
            cancel_flags: Mutex::new(HashMap::new()),
            event_sink: RwLock::new(None),
        };
        store.load_manifest();
        store
    }

    pub fn set_event_sink(&self, sink: OfflineEventSink) {
        if let Ok(mut guard) = self.event_sink.write() {
            *guard = Some(sink);
        }
    }

    fn emit(&self, ev: OfflineEvent) {
        if let Ok(guard) = self.event_sink.read() {
            if let Some(sink) = guard.as_ref() {
                sink(ev);
            }
        }
    }

    fn load_manifest(&self) {
        let Ok(raw) = fs::read_to_string(&self.manifest_path) else {
            return;
        };
        let Ok(decoded) = serde_json::from_str::<HashMap<String, OfflineMediaRecord>>(&raw) else {
            return;
        };
        let orig_len = decoded.len();
        let mut valid = HashMap::new();
        for (id, rec) in decoded {
            if self.root_dir.join(&rec.file_name).is_file() {
                valid.insert(id, rec);
            }
        }
        let dirty = valid.len() != orig_len;
        if let Ok(mut guard) = self.records.write() {
            *guard = valid;
        }
        if dirty {
            self.persist_manifest();
        }
    }

    fn persist_manifest(&self) {
        let snapshot = match self.records.read() {
            Ok(g) => g.clone(),
            Err(_) => return,
        };
        let _ = fs::create_dir_all(&self.root_dir);
        let Ok(json) = serde_json::to_string(&snapshot) else {
            return;
        };
        let tmp = self.root_dir.join("manifest.json.tmp");
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &self.manifest_path);
        }
    }

    pub fn local_url_for(&self, rec: &OfflineMediaRecord) -> String {
        let ext = Path::new(&rec.file_name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if ext.is_empty() {
            format!("{}/local/{}", self.proxy_base_url, rec.id)
        } else {
            format!("{}/local/{}.{}", self.proxy_base_url, rec.id, ext)
        }
    }

    fn to_item(&self, rec: &OfflineMediaRecord) -> OfflineMediaItem {
        OfflineMediaItem {
            id: rec.id.clone(),
            kind: rec.kind.clone(),
            bytes: rec.bytes,
            mime_type: rec.mime_type.clone(),
            local_url: self.local_url_for(rec),
            created_at: rec.created_at,
            accessed_at: rec.accessed_at,
            meta: rec.meta.clone(),
        }
    }

    pub fn resolve_local_file(&self, raw_id: &str) -> Option<ResolvedLocalFile> {
        let id = sanitize_id(raw_id);
        let (file_name, mime_type, should_touch) = {
            let mut guard = self.records.write().ok()?;
            let rec = guard.get_mut(&id)?;
            let now = now_ms();
            let touch = now.saturating_sub(rec.accessed_at) > 60_000;
            if touch {
                rec.accessed_at = now;
            }
            (rec.file_name.clone(), rec.mime_type.clone(), touch)
        };
        let path = self.root_dir.join(&file_name);
        let meta = match fs::metadata(&path) {
            Ok(m) if m.is_file() => m,
            _ => {
                self.remove(&id);
                return None;
            }
        };
        if should_touch {
            self.persist_manifest();
        }
        Some(ResolvedLocalFile {
            path,
            mime_type,
            bytes: meta.len(),
        })
    }

    pub fn get(&self, raw_id: &str) -> Option<OfflineMediaItem> {
        let id = sanitize_id(raw_id);
        let rec = self.records.read().ok()?.get(&id).cloned()?;
        if !self.root_dir.join(&rec.file_name).is_file() {
            self.remove(&id);
            return None;
        }
        Some(self.to_item(&rec))
    }

    pub fn list(&self, kind: Option<&str>) -> Vec<OfflineMediaItem> {
        let guard = match self.records.read() {
            Ok(g) => g,
            Err(_) => return Vec::new(),
        };
        let filter = kind.filter(|k| !k.is_empty());
        let mut items: Vec<OfflineMediaRecord> = guard
            .values()
            .filter(|rec| filter.map_or(true, |k| rec.kind == k))
            .cloned()
            .collect();
        drop(guard);
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items.iter().map(|r| self.to_item(r)).collect()
    }

    pub fn cancel(&self, raw_id: &str) -> bool {
        let id = sanitize_id(raw_id);
        if let Ok(mut flags) = self.cancel_flags.lock() {
            if let Some(flag) = flags.remove(&id) {
                flag.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }

    pub fn remove(&self, raw_id: &str) -> bool {
        let id = sanitize_id(raw_id);
        self.cancel(&id);
        let removed = self
            .records
            .write()
            .ok()
            .and_then(|mut g| g.remove(&id));
        if let Some(rec) = removed {
            let _ = fs::remove_file(self.root_dir.join(&rec.file_name));
            self.persist_manifest();
            return true;
        }
        false
    }

    pub fn clear_kind(&self, kind: &str) -> bool {
        let targets: Vec<OfflineMediaRecord> = match self.records.write() {
            Ok(mut g) => {
                let ids: Vec<String> = g
                    .iter()
                    .filter(|(_, r)| r.kind == kind)
                    .map(|(k, _)| k.clone())
                    .collect();
                ids.into_iter().filter_map(|id| g.remove(&id)).collect()
            }
            Err(_) => return false,
        };
        for rec in &targets {
            self.cancel(&rec.id);
            let _ = fs::remove_file(self.root_dir.join(&rec.file_name));
        }
        if !targets.is_empty() {
            self.persist_manifest();
        }
        true
    }

    pub fn set_cache_limit(&self, kind: &str, max_bytes: u64) -> bool {
        if let Ok(mut g) = self.kind_limits.write() {
            g.insert(kind.to_string(), max_bytes);
        }
        self.prune_kind_if_needed(kind);
        true
    }

    pub fn get_usage(&self) -> OfflineUsage {
        let mut total_bytes = 0u64;
        let mut by_kind: HashMap<String, OfflineKindUsage> = HashMap::new();
        if let Ok(g) = self.records.read() {
            for rec in g.values() {
                total_bytes += rec.bytes;
                let entry = by_kind.entry(rec.kind.clone()).or_insert(OfflineKindUsage {
                    count: 0,
                    bytes: 0,
                });
                entry.count += 1;
                entry.bytes += rec.bytes;
            }
        }
        OfflineUsage {
            total_bytes,
            by_kind,
        }
    }

    pub async fn download(&self, req: OfflineDownloadRequest) -> OfflineDownloadResponse {
        let id = sanitize_id(&req.id);
        let Ok(parsed_url) = Url::parse(req.url.trim()) else {
            return OfflineDownloadResponse {
                ok: false,
                local_url: None,
                bytes: None,
                error: Some("无效的下载地址".into()),
            };
        };
        if id.is_empty() || (parsed_url.scheme() != "http" && parsed_url.scheme() != "https") {
            return OfflineDownloadResponse {
                ok: false,
                local_url: None,
                bytes: None,
                error: Some("仅支持 http/https 下载地址".into()),
            };
        }

        self.cancel(&id);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut flags) = self.cancel_flags.lock() {
            flags.insert(id.clone(), Arc::clone(&cancel_flag));
        }

        let _ = fs::create_dir_all(&self.root_dir);
        let part_path = self.root_dir.join(format!("{}.part", id));
        let kind = req.kind.clone();

        let mut builder = self.client.get(parsed_url.clone());
        let mut has_ua = false;
        for (k, v) in &req.headers {
            if k.trim().is_empty() || v.trim().is_empty() {
                continue;
            }
            if k.eq_ignore_ascii_case("user-agent") {
                has_ua = true;
            }
            builder = builder.header(k.trim(), v.trim());
        }
        if !has_ua {
            builder = builder.header("User-Agent", DEFAULT_UA);
        }

        let outcome = async {
            let resp = builder
                .send()
                .await
                .map_err(|e| format!("请求失败: {}", e))?;
            if !resp.status().is_success() {
                return Err(format!("上游返回 HTTP {}", resp.status().as_u16()));
            }
            let resp_mime = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let total_bytes = resp.content_length().unwrap_or(0);
            let ext = infer_extension(
                req.url.trim(),
                req.file_name.as_deref(),
                req.mime_type.as_deref().or(resp_mime.as_deref()),
            );
            let resolved_mime =
                infer_mime_type(&ext, req.mime_type.as_deref().or(resp_mime.as_deref()));
            let final_file_name = format!("{}.{}", id, ext);
            let final_path = self.root_dir.join(&final_file_name);

            let mut file = fs::File::create(&part_path)
                .map_err(|e| format!("创建本地文件失败: {}", e))?;
            let mut stream = resp.bytes_stream();
            let mut downloaded: u64 = 0;
            let mut last_emit = Instant::now() - Duration::from_secs(1);

            while let Some(chunk_res) = stream.next().await {
                if cancel_flag.load(Ordering::SeqCst) {
                    return Err("__CANCELLED__".into());
                }
                let chunk = chunk_res.map_err(|e| format!("读取音频流失败: {}", e))?;
                if !chunk.is_empty() {
                    file.write_all(&chunk)
                        .map_err(|e| format!("写入本地文件失败: {}", e))?;
                    downloaded += chunk.len() as u64;
                    if last_emit.elapsed() >= Duration::from_millis(180) {
                        last_emit = Instant::now();
                        let pct = if total_bytes > 0 {
                            ((downloaded as f64) * 100.0 / (total_bytes as f64)).min(99.0)
                        } else {
                            0.0
                        };
                        self.emit(OfflineEvent {
                            id: id.clone(),
                            kind: kind.clone(),
                            status: "downloading".into(),
                            downloaded_bytes: downloaded,
                            total_bytes,
                            percent: pct,
                            local_url: None,
                            message: None,
                        });
                    }
                }
            }
            file.flush().map_err(|e| format!("刷新本地文件失败: {}", e))?;
            drop(file);

            if cancel_flag.load(Ordering::SeqCst) {
                return Err("__CANCELLED__".into());
            }
            if downloaded == 0 {
                return Err("下载内容为空".into());
            }

            if let Ok(g) = self.records.read() {
                if let Some(prev) = g.get(&id) {
                    if prev.file_name != final_file_name {
                        let _ = fs::remove_file(self.root_dir.join(&prev.file_name));
                    }
                }
            }
            let _ = fs::remove_file(&final_path);
            fs::rename(&part_path, &final_path)
                .map_err(|e| format!("提交本地文件失败: {}", e))?;

            let now = now_ms();
            let rec = OfflineMediaRecord {
                id: id.clone(),
                kind: kind.clone(),
                file_name: final_file_name,
                mime_type: resolved_mime,
                bytes: downloaded,
                created_at: now,
                accessed_at: now,
                meta: req.meta,
            };
            let local_url = self.local_url_for(&rec);
            if let Ok(mut g) = self.records.write() {
                g.insert(id.clone(), rec);
            }
            self.persist_manifest();
            self.prune_kind_if_needed(&kind);

            Ok((local_url, downloaded))
        }
        .await;

        if let Ok(mut flags) = self.cancel_flags.lock() {
            if let Some(current) = flags.get(&id) {
                if Arc::ptr_eq(current, &cancel_flag) {
                    flags.remove(&id);
                }
            }
        }

        match outcome {
            Ok((local_url, bytes)) => {
                self.emit(OfflineEvent {
                    id,
                    kind,
                    status: "completed".into(),
                    downloaded_bytes: bytes,
                    total_bytes: bytes,
                    percent: 100.0,
                    local_url: Some(local_url.clone()),
                    message: None,
                });
                OfflineDownloadResponse {
                    ok: true,
                    local_url: Some(local_url),
                    bytes: Some(bytes),
                    error: None,
                }
            }
            Err(err) => {
                let _ = fs::remove_file(&part_path);
                let is_cancel = err == "__CANCELLED__";
                let msg = if is_cancel {
                    "已取消".to_string()
                } else {
                    err
                };
                self.emit(OfflineEvent {
                    id,
                    kind,
                    status: if is_cancel { "cancelled" } else { "error" }.into(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0.0,
                    local_url: None,
                    message: Some(msg.clone()),
                });
                OfflineDownloadResponse {
                    ok: false,
                    local_url: None,
                    bytes: None,
                    error: Some(msg),
                }
            }
        }
    }

    fn prune_kind_if_needed(&self, kind: &str) {
        let limit = self
            .kind_limits
            .read()
            .ok()
            .and_then(|g| g.get(kind).copied())
            .unwrap_or(0);
        if limit == 0 {
            return;
        }
        let to_delete: Vec<OfflineMediaRecord> = {
            let Ok(mut g) = self.records.write() else {
                return;
            };
            let mut items: Vec<OfflineMediaRecord> = g
                .values()
                .filter(|r| r.kind == kind)
                .cloned()
                .collect();
            let mut total: u64 = items.iter().map(|r| r.bytes).sum();
            if total <= limit {
                return;
            }
            items.sort_by_key(|r| r.accessed_at);
            let mut removed = Vec::new();
            for rec in items {
                if total <= limit {
                    break;
                }
                if g.remove(&rec.id).is_some() {
                    total = total.saturating_sub(rec.bytes);
                    removed.push(rec);
                }
            }
            removed
        };
        for rec in &to_delete {
            let _ = fs::remove_file(self.root_dir.join(&rec.file_name));
        }
        if !to_delete.is_empty() {
            self.persist_manifest();
        }
    }
}
