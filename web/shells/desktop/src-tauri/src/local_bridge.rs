use crate::offline_store::OfflineStore;
use bytes::Bytes;
use futures_util::TryStreamExt;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{HeaderName, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio::net::TcpListener;
use url::Url;

const MAX_RULES: usize = 256;
const MAX_M3U8_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterRuleRequest {
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub slot: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterRuleResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
}

#[derive(Debug, Clone)]
struct StreamRule {
    url: String,
    headers: HashMap<String, String>,
}

struct RuleStore {
    rules: HashMap<String, StreamRule>,
    slots: HashMap<u32, String>,
    order: VecDeque<String>,
}

impl RuleStore {
    fn new() -> Self {
        Self {
            rules: HashMap::new(),
            slots: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn insert(&mut self, token: String, rule: StreamRule, slot: Option<u32>) {
        if let Some(s) = slot {
            if let Some(prev_token) = self.slots.insert(s, token.clone()) {
                self.rules.remove(&prev_token);
            }
        }
        self.rules.insert(token.clone(), rule);
        self.order.push_back(token);
        while self.rules.len() > MAX_RULES {
            if let Some(oldest) = self.order.pop_front() {
                self.rules.remove(&oldest);
            } else {
                break;
            }
        }
    }

    fn get(&self, token: &str) -> Option<StreamRule> {
        self.rules.get(token).cloned()
    }
}

struct BridgeState {
    base_url: String,
    client: reqwest::Client,
    store: RwLock<RuleStore>,
    offline: RwLock<Option<Arc<OfflineStore>>>,
    seq: AtomicU64,
}

impl BridgeState {
    fn register(&self, req: RegisterRuleRequest) -> RegisterRuleResponse {
        let trimmed = req.url.trim();
        let parsed = match Url::parse(trimmed) {
            Ok(u) if u.scheme() == "http" || u.scheme() == "https" => u,
            _ => {
                return RegisterRuleResponse {
                    ok: false,
                    proxy_url: None,
                }
            }
        };
        let n = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let token = format!("r{:x}", n);
        let rule = StreamRule {
            url: parsed.to_string(),
            headers: req.headers,
        };
        if let Ok(mut guard) = self.store.write() {
            guard.insert(token.clone(), rule, req.slot);
        }
        RegisterRuleResponse {
            ok: true,
            proxy_url: Some(format!("{}/stream?id={}", self.base_url, token)),
        }
    }
}

#[derive(Clone)]
pub struct LocalBridge {
    state: Arc<BridgeState>,
}

impl LocalBridge {
    pub async fn start() -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("无法绑定本机直连桥 127.0.0.1:0: {}", e))?;
        let addr = listener
            .local_addr()
            .map_err(|e| format!("读取本机直连桥地址失败: {}", e))?;
        let base_url = format!("http://127.0.0.1:{}", addr.port());

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .danger_accept_invalid_certs(true)
            .redirect(reqwest::redirect::Policy::limited(8))
            .build()
            .map_err(|e| format!("初始化直连桥 HTTP 客户端失败: {}", e))?;

        let state = Arc::new(BridgeState {
            base_url,
            client,
            store: RwLock::new(RuleStore::new()),
            offline: RwLock::new(None),
            seq: AtomicU64::new(0),
        });

        let accept_state = state.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let io = TokioIo::new(stream);
                let svc_state = accept_state.clone();
                tokio::spawn(async move {
                    let svc = service_fn(move |req| {
                        let st = svc_state.clone();
                        async move { Ok::<_, Infallible>(handle_request(req, st).await) }
                    });
                    let _ = http1::Builder::new().serve_connection(io, svc).await;
                });
            }
        });

        Ok(Self { state })
    }

    pub fn base_url(&self) -> &str {
        &self.state.base_url
    }

    pub fn register_rule(&self, req: RegisterRuleRequest) -> RegisterRuleResponse {
        self.state.register(req)
    }

    pub fn set_offline_store(&self, store: Arc<OfflineStore>) {
        if let Ok(mut guard) = self.state.offline.write() {
            *guard = Some(store);
        }
    }
}

type BoxedBody = BoxBody<Bytes, std::io::Error>;

fn full_body(data: impl Into<Bytes>) -> BoxedBody {
    Full::new(data.into())
        .map_err(|never| match never {})
        .boxed()
}

fn add_cors_headers(resp: &mut Response<BoxedBody>) {
    let h = resp.headers_mut();
    h.insert(
        HeaderName::from_static("access-control-allow-origin"),
        HeaderValue::from_static("*"),
    );
    h.insert(
        HeaderName::from_static("access-control-allow-methods"),
        HeaderValue::from_static("GET, HEAD, OPTIONS, POST"),
    );
    h.insert(
        HeaderName::from_static("access-control-allow-headers"),
        HeaderValue::from_static("*"),
    );
    h.insert(
        HeaderName::from_static("access-control-expose-headers"),
        HeaderValue::from_static("*"),
    );
    h.insert(
        HeaderName::from_static("access-control-max-age"),
        HeaderValue::from_static("86400"),
    );
}

fn json_response(status: StatusCode, body: String) -> Response<BoxedBody> {
    let mut resp = Response::builder()
        .status(status)
        .header("content-type", "application/json; charset=utf-8")
        .body(full_body(body))
        .unwrap();
    add_cors_headers(&mut resp);
    resp
}

fn text_response(status: StatusCode, msg: &str) -> Response<BoxedBody> {
    let mut resp = Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .body(full_body(msg.to_string()))
        .unwrap();
    add_cors_headers(&mut resp);
    resp
}

fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
            | "content-length"
            | "accept-encoding"
    )
}

fn is_m3u8_response(url: &str, content_type: Option<&str>) -> bool {
    if let Some(ct) = content_type {
        let low = ct.to_ascii_lowercase();
        if low.contains("mpegurl") || low.contains("m3u8") {
            return true;
        }
    }
    let path_part = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    path_part.ends_with(".m3u8")
}

fn percent_encode_query_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn rewrite_m3u8(playlist: &str, upstream_url: &Url, base_url: &str, token: &str) -> String {
    let mut out = String::with_capacity(playlist.len() + 256);
    for line in playlist.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            // Rewrite URI="..." attributes inside #EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA
            if let Some(rewritten) = rewrite_m3u8_uri_attr(line, upstream_url, base_url, token) {
                out.push_str(&rewritten);
            } else {
                out.push_str(line);
            }
            out.push('\n');
        } else if let Ok(resolved) = upstream_url.join(trimmed) {
            out.push_str(&format!(
                "{}/stream?id={}&u={}\n",
                base_url,
                token,
                percent_encode_query_value(resolved.as_str())
            ));
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

fn rewrite_m3u8_uri_attr(
    line: &str,
    upstream_url: &Url,
    base_url: &str,
    token: &str,
) -> Option<String> {
    let marker = "URI=\"";
    let start = line.find(marker)?;
    let val_start = start + marker.len();
    let rest = &line[val_start..];
    let end_rel = rest.find('"')?;
    let raw_uri = &rest[..end_rel];
    let resolved = upstream_url.join(raw_uri).ok()?;
    let proxied = format!(
        "{}/stream?id={}&u={}",
        base_url,
        token,
        percent_encode_query_value(resolved.as_str())
    );
    let mut rebuilt = String::with_capacity(line.len() + proxied.len());
    rebuilt.push_str(&line[..val_start]);
    rebuilt.push_str(&proxied);
    rebuilt.push_str(&rest[end_rel..]);
    Some(rebuilt)
}

async fn handle_request(req: Request<Incoming>, state: Arc<BridgeState>) -> Response<BoxedBody> {
    if req.method() == Method::OPTIONS {
        let mut resp = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(full_body(Bytes::new()))
            .unwrap();
        add_cors_headers(&mut resp);
        return resp;
    }

    let path = req.uri().path();
    match (req.method(), path) {
        (&Method::GET, "/health") => json_response(StatusCode::OK, "{\"ok\":true}".to_string()),
        (&Method::POST, "/__register") => {
            let Ok(collected) = req.into_body().collect().await else {
                return text_response(StatusCode::BAD_REQUEST, "Failed to read request body");
            };
            let body_bytes = collected.to_bytes();
            let Ok(payload) = serde_json::from_slice::<RegisterRuleRequest>(&body_bytes) else {
                return text_response(StatusCode::BAD_REQUEST, "Invalid JSON payload");
            };
            let res = state.register(payload);
            let json = serde_json::to_string(&res).unwrap_or_else(|_| "{\"ok\":false}".into());
            json_response(StatusCode::OK, json)
        }
        (&Method::GET, "/stream") | (&Method::HEAD, "/stream") => {
            handle_stream_proxy(req, state).await
        }
        (&Method::GET, p) | (&Method::HEAD, p) if p.starts_with("/local/") => {
            handle_local_offline(req, state).await
        }
        _ => text_response(StatusCode::NOT_FOUND, "Not Found"),
    }
}

async fn handle_local_offline(
    req: Request<Incoming>,
    state: Arc<BridgeState>,
) -> Response<BoxedBody> {
    let suffix = req.uri().path().trim_start_matches("/local/");
    let raw_id = suffix.split('.').next().unwrap_or(suffix);
    let store = state.offline.read().ok().and_then(|g| g.clone());
    let Some(store) = store else {
        return text_response(StatusCode::NOT_FOUND, "Offline store not available");
    };
    let Some(local) = store.resolve_local_file(raw_id) else {
        return text_response(StatusCode::NOT_FOUND, "Offline file not found");
    };
    if local.bytes == 0 {
        return text_response(StatusCode::NOT_FOUND, "Empty offline file");
    }

    let total = local.bytes;
    let mut start: u64 = 0;
    let mut end: u64 = total - 1;
    let mut is_partial = false;

    if let Some(range_val) = req.headers().get("range").and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=").or_else(|| range_val.strip_prefix("BYTES=")) {
            let first = spec.split(',').next().unwrap_or("").trim();
            if let Some((a, b)) = first.split_once('-') {
                if a.is_empty() {
                    if let Ok(suffix_len) = b.parse::<u64>() {
                        if suffix_len > 0 {
                            start = total.saturating_sub(suffix_len);
                            end = total - 1;
                            is_partial = true;
                        }
                    }
                } else if let Ok(s) = a.parse::<u64>() {
                    if s >= total {
                        let mut resp = Response::builder()
                            .status(StatusCode::RANGE_NOT_SATISFIABLE)
                            .header("content-range", format!("bytes */{}", total))
                            .body(full_body(Bytes::new()))
                            .unwrap();
                        add_cors_headers(&mut resp);
                        return resp;
                    }
                    start = s;
                    end = if b.is_empty() {
                        total - 1
                    } else if let Ok(e) = b.parse::<u64>() {
                        e.max(start).min(total - 1)
                    } else {
                        total - 1
                    };
                    is_partial = true;
                }
            }
        }
    }

    let content_len = end - start + 1;
    let status = if is_partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };

    if req.method() == Method::HEAD {
        let mut builder = Response::builder()
            .status(status)
            .header("content-type", local.mime_type)
            .header("content-length", content_len.to_string())
            .header("accept-ranges", "bytes")
            .header("cache-control", "private, max-age=3600");
        if is_partial {
            builder = builder.header("content-range", format!("bytes {}-{}/{}", start, end, total));
        }
        let mut resp = builder.body(full_body(Bytes::new())).unwrap();
        add_cors_headers(&mut resp);
        return resp;
    }

    let Ok(mut file) = File::open(&local.path) else {
        return text_response(StatusCode::NOT_FOUND, "Unable to open offline file");
    };
    if file.seek(SeekFrom::Start(start)).is_err() {
        return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to seek file");
    }

    let body_stream = futures_util::stream::unfold(
        (file, content_len),
        |(mut f, mut remaining)| async move {
            if remaining == 0 {
                return None;
            }
            let read_len = (remaining.min(64 * 1024)) as usize;
            let (f, res) = tokio::task::spawn_blocking(move || {
                let mut buf = vec![0u8; read_len];
                let r = f.read(&mut buf).map(|n| {
                    buf.truncate(n);
                    buf
                });
                (f, r)
            })
            .await
            .ok()?;

            match res {
                Ok(buf) if !buf.is_empty() => {
                    remaining = remaining.saturating_sub(buf.len() as u64);
                    Some((Ok::<_, std::io::Error>(Frame::data(Bytes::from(buf))), (f, remaining)))
                }
                Ok(_) => None,
                Err(e) => Some((Err(e), (f, 0))),
            }
        },
    );

    let mut builder = Response::builder()
        .status(status)
        .header("content-type", local.mime_type)
        .header("content-length", content_len.to_string())
        .header("accept-ranges", "bytes")
        .header("cache-control", "private, max-age=3600");
    if is_partial {
        builder = builder.header("content-range", format!("bytes {}-{}/{}", start, end, total));
    }
    let mut resp = builder.body(StreamBody::new(body_stream).boxed()).unwrap();
    add_cors_headers(&mut resp);
    resp
}

async fn handle_stream_proxy(
    req: Request<Incoming>,
    state: Arc<BridgeState>,
) -> Response<BoxedBody> {
    let query = req.uri().query().unwrap_or("");
    let params: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect();

    let Some(token) = params.get("id") else {
        return text_response(StatusCode::BAD_REQUEST, "Missing stream id");
    };

    let rule = match state.store.read() {
        Ok(guard) => guard.get(token),
        Err(_) => None,
    };
    let Some(rule) = rule else {
        return text_response(StatusCode::NOT_FOUND, "Stream rule not found or expired");
    };

    let target_str = params
        .get("u")
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        .map(String::as_str)
        .unwrap_or(rule.url.as_str());

    let Ok(target_url) = Url::parse(target_str) else {
        return text_response(StatusCode::BAD_REQUEST, "Invalid target URL");
    };

    let method = if req.method() == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    let mut upstream_req = state.client.request(method.clone(), target_url.clone());

    // Forward essential client headers (Range, conditional requests, Accept)
    for key in [
        "range",
        "if-range",
        "if-none-match",
        "if-modified-since",
        "accept",
    ] {
        if let Some(val) = req.headers().get(key) {
            if let Ok(s) = val.to_str() {
                upstream_req = upstream_req.header(key, s);
            }
        }
    }

    // Inject rule's custom headers (Referer, User-Agent, Cookie, Origin, etc.)
    for (k, v) in &rule.headers {
        let name = k.trim();
        if name.is_empty() || is_hop_by_hop(name) {
            continue;
        }
        upstream_req = upstream_req.header(name, v.as_str());
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(e) => {
            return text_response(
                StatusCode::BAD_GATEWAY,
                &format!("Upstream fetch failed: {}", e),
            );
        }
    };

    let status = StatusCode::from_u16(upstream_resp.status().as_u16())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    let final_url = upstream_resp.url().clone();
    let content_type = upstream_resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    // Rewrite small HLS M3U8 playlists so segment requests inherit rule headers automatically
    if method == reqwest::Method::GET
        && status.is_success()
        && is_m3u8_response(final_url.as_str(), content_type.as_deref())
    {
        let within_limit = upstream_resp
            .content_length()
            .map(|len| (len as usize) <= MAX_M3U8_BYTES)
            .unwrap_or(true);
        if within_limit {
            if let Ok(bytes) = upstream_resp.bytes().await {
                if bytes.len() <= MAX_M3U8_BYTES {
                    if let Ok(text) = std::str::from_utf8(&bytes) {
                        if text.trim_start().starts_with("#EXTM3U") {
                            let rewritten =
                                rewrite_m3u8(text, &final_url, &state.base_url, token);
                            let mut resp = Response::builder()
                                .status(status)
                                .header(
                                    "content-type",
                                    content_type
                                        .as_deref()
                                        .unwrap_or("application/vnd.apple.mpegurl"),
                                )
                                .header("cache-control", "no-store")
                                .body(full_body(rewritten))
                                .unwrap();
                            add_cors_headers(&mut resp);
                            return resp;
                        }
                    }
                }
                let mut resp = Response::builder()
                    .status(status)
                    .header(
                        "content-type",
                        content_type.as_deref().unwrap_or("application/octet-stream"),
                    )
                    .body(full_body(bytes))
                    .unwrap();
                add_cors_headers(&mut resp);
                return resp;
            }
            return text_response(StatusCode::BAD_GATEWAY, "Failed to read playlist body");
        }
    }

    let mut builder = Response::builder().status(status);
    for key in [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
        "last-modified",
        "cache-control",
        "content-disposition",
    ] {
        if let Some(val) = upstream_resp.headers().get(key) {
            if let Ok(hv) = HeaderValue::from_bytes(val.as_bytes()) {
                builder = builder.header(key, hv);
            }
        }
    }

    let body: BoxedBody = if method == reqwest::Method::HEAD {
        full_body(Bytes::new())
    } else {
        let stream = upstream_resp
            .bytes_stream()
            .map_ok(Frame::data)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
        StreamBody::new(stream).boxed()
    };

    let mut resp = builder.body(body).unwrap();
    add_cors_headers(&mut resp);
    resp
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn test_local_bridge_range_headers_and_cors() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream.local_addr().unwrap();

        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = upstream.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req_str = String::from_utf8_lossy(&buf[..n]).to_string();
                    let lower = req_str.to_ascii_lowercase();

                    if req_str.starts_with("GET /video.mp4") {
                        assert!(lower.contains("referer: https://pan.quark.cn/"));
                        assert!(lower.contains("user-agent: cinebox-test-ua"));
                        assert!(lower.contains("cookie: sid=abc123"));
                        if lower.contains("range: bytes=0-4") {
                            let resp = "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-4/10\r\nAccept-Ranges: bytes\r\nContent-Length: 5\r\nConnection: close\r\n\r\n01234";
                            let _ = sock.write_all(resp.as_bytes()).await;
                        } else {
                            let resp = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 10\r\nConnection: close\r\n\r\n0123456789";
                            let _ = sock.write_all(resp.as_bytes()).await;
                        }
                    } else if req_str.starts_with("GET /live/index.m3u8") {
                        let body = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.0,\nseg0.ts\n";
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = sock.write_all(resp.as_bytes()).await;
                    }
                });
            }
        });

        let bridge = LocalBridge::start().await.expect("bridge start failed");
        assert!(bridge.base_url().starts_with("http://127.0.0.1:"));

        let mut headers = HashMap::new();
        headers.insert("Referer".into(), "https://pan.quark.cn/".into());
        headers.insert("User-Agent".into(), "cinebox-test-ua".into());
        headers.insert("Cookie".into(), "sid=abc123".into());

        let reg = bridge.register_rule(RegisterRuleRequest {
            url: format!("http://127.0.0.1:{}/video.mp4", upstream_addr.port()),
            headers: headers.clone(),
            slot: Some(1),
        });
        assert!(reg.ok);
        let proxy_url = reg.proxy_url.expect("proxyUrl missing");
        assert!(proxy_url.starts_with(&format!("{}/stream?id=", bridge.base_url())));

        let client = reqwest::Client::new();

        // 1. Verify Range 206 streaming + CORS + custom header injection
        let resp = client
            .get(&proxy_url)
            .header("Range", "bytes=0-4")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 206);
        assert_eq!(
            resp.headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            resp.headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok()),
            Some("bytes 0-4/10")
        );
        let body = resp.text().await.unwrap();
        assert_eq!(body, "01234");

        // 2. Verify OPTIONS preflight
        let opt_resp = client
            .request(reqwest::Method::OPTIONS, &proxy_url)
            .send()
            .await
            .unwrap();
        assert_eq!(opt_resp.status().as_u16(), 204);
        assert_eq!(
            opt_resp
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );

        // 3. Verify M3U8 rewriting keeps segment & key URLs on local bridge
        let m3u8_reg = bridge.register_rule(RegisterRuleRequest {
            url: format!("http://127.0.0.1:{}/live/index.m3u8", upstream_addr.port()),
            headers,
            slot: Some(2),
        });
        let m3u8_resp = client
            .get(m3u8_reg.proxy_url.unwrap())
            .send()
            .await
            .unwrap();
        assert_eq!(m3u8_resp.status().as_u16(), 200);
        let m3u8_text = m3u8_resp.text().await.unwrap();
        assert!(m3u8_text.contains(&format!("{}/stream?id=", bridge.base_url())));
        assert!(m3u8_text.contains("seg0.ts"));
        assert!(m3u8_text.contains("key.bin"));
    }
}
