use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerEndpoint {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub preferred_ip: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MpvSettings {
    #[serde(default = "default_hwdec")]
    pub hwdec: String,
    #[serde(default = "default_gpu_api")]
    pub gpu_api: String,
    #[serde(default)]
    pub hdr_passthrough: bool,
    #[serde(default)]
    pub audio_passthrough: bool,
    #[serde(default)]
    pub deband: bool,
    #[serde(default = "default_shader_preset")]
    pub shader_preset: String,
    #[serde(default = "default_cache_mb")]
    pub cache_mb: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSettings {
    #[serde(default = "default_true")]
    pub doh_enabled: bool,
    #[serde(default = "default_doh_provider")]
    pub doh_provider: String,
    #[serde(default = "default_true")]
    pub ipv4_first: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub endpoints: Vec<ServerEndpoint>,
    #[serde(default)]
    pub active_endpoint_id: Option<String>,
    #[serde(default)]
    pub mpv: MpvSettings,
    #[serde(default)]
    pub network: NetworkSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHealth {
    pub endpoint_id: String,
    pub name: String,
    pub url: String,
    pub reachable: bool,
    pub status_code: Option<u16>,
    pub latency_ms: Option<u64>,
    pub resolved_ip: Option<String>,
    pub error: Option<String>,
}

fn default_true() -> bool {
    true
}
fn default_hwdec() -> String {
    #[cfg(target_os = "macos")]
    {
        "videotoolbox".to_string()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "d3d11va".to_string()
    }
}
fn default_gpu_api() -> String {
    #[cfg(target_os = "macos")]
    {
        "auto".to_string()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "d3d11".to_string()
    }
}
fn default_shader_preset() -> String {
    "none".to_string()
}
fn default_cache_mb() -> u32 {
    256
}
fn default_doh_provider() -> String {
    "alidns".to_string()
}

impl Default for MpvSettings {
    fn default() -> Self {
        Self {
            hwdec: default_hwdec(),
            gpu_api: default_gpu_api(),
            hdr_passthrough: false,
            audio_passthrough: false,
            deband: false,
            shader_preset: default_shader_preset(),
            cache_mb: default_cache_mb(),
        }
    }
}

impl Default for NetworkSettings {
    fn default() -> Self {
        Self {
            doh_enabled: true,
            doh_provider: default_doh_provider(),
            ipv4_first: true,
        }
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            endpoints: Vec::new(),
            active_endpoint_id: None,
            mpv: MpvSettings::default(),
            network: NetworkSettings::default(),
        }
    }
}

pub fn default_config_path(app_config_dir: Option<PathBuf>) -> PathBuf {
    if let Some(dir) = app_config_dir {
        return dir.join("config.json");
    }
    let home = std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".cinebox-desktop").join("config.json")
}

pub fn normalize_endpoint_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("服务器地址不能为空".to_string());
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        let lower = trimmed.to_ascii_lowercase();
        let is_local_or_ip = lower.starts_with("localhost")
            || lower.starts_with("127.")
            || lower.starts_with("10.")
            || lower.starts_with("192.168.")
            || lower.starts_with("100.")
            || lower.starts_with('[')
            || lower
                .split(':')
                .next()
                .map(|h| h.parse::<IpAddr>().is_ok())
                .unwrap_or(false);
        if is_local_or_ip {
            format!("http://{}", trimmed)
        } else {
            format!("https://{}", trimmed)
        }
    };

    let parsed = Url::parse(&with_scheme).map_err(|e| format!("无效的服务器地址: {}", e))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("仅支持 http:// 或 https:// 协议".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("服务器地址缺少主机名".to_string());
    }
    let normalized = parsed.to_string();
    Ok(normalized.trim_end_matches('/').to_string())
}

pub fn load_config(path: &Path) -> AppConfig {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return AppConfig::default();
    };
    serde_json::from_str::<AppConfig>(&raw).unwrap_or_default()
}

pub fn save_config(path: &Path, config: &AppConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建配置目录 {}: {}", parent.display(), e))?;
    }
    let json = serde_json::to_string_pretty(config)
        .map_err(|e| format!("序列化配置失败: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json.as_bytes())
        .map_err(|e| format!("写入临时配置失败: {}", e))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("保存配置失败: {}", e))?;
    Ok(())
}

#[derive(Deserialize)]
struct DohResponse {
    #[serde(rename = "Answer")]
    answer: Option<Vec<DohAnswer>>,
}

#[derive(Deserialize)]
struct DohAnswer {
    #[serde(rename = "type")]
    record_type: u16,
    data: String,
}

/// Resolve a hostname using DNS-over-HTTPS (AliDNS / DNSPod / Cloudflare)
pub async fn resolve_doh_ip(host: &str, provider: &str, ipv4_first: bool) -> Option<IpAddr> {
    if host.parse::<IpAddr>().is_ok() || host.eq_ignore_ascii_case("localhost") {
        return None;
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .ok()?;

    let record_types: &[(&str, u16)] = if ipv4_first {
        &[("A", 1), ("AAAA", 28)]
    } else {
        &[("AAAA", 28), ("A", 1)]
    };

    for &(qtype, expected_code) in record_types {
        let endpoint = match provider {
            "dnspod" => format!("https://1.12.12.12/resolve?name={}&type={}", host, qtype),
            "cloudflare" => format!("https://1.1.1.1/dns-query?name={}&type={}", host, qtype),
            _ => format!("https://223.5.5.5/resolve?name={}&type={}", host, qtype),
        };
        let mut req = client.get(&endpoint);
        if provider == "cloudflare" {
            req = req.header("Accept", "application/dns-json");
        }
        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<DohResponse>().await {
                    if let Some(answers) = parsed.answer {
                        for ans in answers {
                            if ans.record_type == expected_code {
                                if let Ok(ip) = ans.data.trim().parse::<IpAddr>() {
                                    return Some(ip);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

pub async fn probe_endpoint(
    endpoint: &ServerEndpoint,
    network: &NetworkSettings,
) -> EndpointHealth {
    let base_url = match normalize_endpoint_url(&endpoint.url) {
        Ok(u) => u,
        Err(err) => {
            return EndpointHealth {
                endpoint_id: endpoint.id.clone(),
                name: endpoint.name.clone(),
                url: endpoint.url.clone(),
                reachable: false,
                status_code: None,
                latency_ms: None,
                resolved_ip: None,
                error: Some(err),
            };
        }
    };

    let parsed = match Url::parse(&base_url) {
        Ok(u) => u,
        Err(e) => {
            return EndpointHealth {
                endpoint_id: endpoint.id.clone(),
                name: endpoint.name.clone(),
                url: base_url,
                reachable: false,
                status_code: None,
                latency_ms: None,
                resolved_ip: None,
                error: Some(e.to_string()),
            };
        }
    };

    let host = parsed.host_str().unwrap_or_default().to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);

    // Optional Cloudflare preferred IP override, otherwise DoH if enabled
    let mut override_ip: Option<IpAddr> = endpoint
        .preferred_ip
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<IpAddr>().ok());

    if override_ip.is_none() && network.doh_enabled {
        override_ip = resolve_doh_ip(&host, &network.doh_provider, network.ipv4_first).await;
    }

    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .danger_accept_invalid_certs(false)
        .redirect(reqwest::redirect::Policy::limited(5));

    if let Some(ip) = override_ip {
        builder = builder.resolve(&host, SocketAddr::new(ip, port));
    }

    let client = match builder.build() {
        Ok(c) => c,
        Err(e) => {
            return EndpointHealth {
                endpoint_id: endpoint.id.clone(),
                name: endpoint.name.clone(),
                url: base_url,
                reachable: false,
                status_code: None,
                latency_ms: None,
                resolved_ip: override_ip.map(|ip| ip.to_string()),
                error: Some(format!("HTTP 客户端初始化失败: {}", e)),
            };
        }
    };

    let started = Instant::now();
    let health_url = format!("{}/api/health", base_url);
    let resp = match client.get(&health_url).send().await {
        Ok(r) if r.status().as_u16() == 404 => client.get(&base_url).send().await,
        other => other,
    };

    match resp {
        Ok(r) => {
            let status = r.status().as_u16();
            let elapsed = started.elapsed().as_millis() as u64;
            let remote_ip = r
                .remote_addr()
                .map(|a| a.ip().to_string())
                .or_else(|| override_ip.map(|ip| ip.to_string()));
            let ok = (200..400).contains(&status);
            EndpointHealth {
                endpoint_id: endpoint.id.clone(),
                name: endpoint.name.clone(),
                url: base_url,
                reachable: ok,
                status_code: Some(status),
                latency_ms: Some(elapsed),
                resolved_ip: remote_ip,
                error: if ok {
                    None
                } else {
                    Some(format!("HTTP {}", status))
                },
            }
        }
        Err(e) => EndpointHealth {
            endpoint_id: endpoint.id.clone(),
            name: endpoint.name.clone(),
            url: base_url,
            reachable: false,
            status_code: None,
            latency_ms: None,
            resolved_ip: override_ip.map(|ip| ip.to_string()),
            error: Some(e.to_string()),
        },
    }
}

pub async fn probe_all_endpoints(cfg: &AppConfig) -> Vec<EndpointHealth> {
    let futures = cfg
        .endpoints
        .iter()
        .filter(|ep| ep.enabled)
        .map(|ep| probe_endpoint(ep, &cfg.network));
    join_all(futures).await
}

pub fn select_best_endpoint(results: &[EndpointHealth]) -> Option<&EndpointHealth> {
    results
        .iter()
        .filter(|r| r.reachable)
        .min_by_key(|r| r.latency_ms.unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn test_normalize_endpoint_url() {
        assert_eq!(
            normalize_endpoint_url("tv.example.com/").unwrap(),
            "https://tv.example.com"
        );
        assert_eq!(
            normalize_endpoint_url("https://tv.example.com:8443/").unwrap(),
            "https://tv.example.com:8443"
        );
        assert_eq!(
            normalize_endpoint_url("192.168.1.10:3000").unwrap(),
            "http://192.168.1.10:3000"
        );
        assert_eq!(
            normalize_endpoint_url("localhost:5173/").unwrap(),
            "http://localhost:5173"
        );
        assert_eq!(
            normalize_endpoint_url("[::1]:8080").unwrap(),
            "http://[::1]:8080"
        );
        assert!(normalize_endpoint_url("   ").is_err());
    }

    #[test]
    fn test_config_persistence_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "cinebox_cfg_test_{}",
            std::process::id()
        ));
        let path = dir.join("config.json");
        let cfg = AppConfig {
            endpoints: vec![
                ServerEndpoint {
                    id: "ep1".into(),
                    name: "Cloudflare".into(),
                    url: "https://cinebox.example.com".into(),
                    preferred_ip: Some("104.16.132.229".into()),
                    enabled: true,
                },
                ServerEndpoint {
                    id: "ep2".into(),
                    name: "Tailscale".into(),
                    url: "http://100.64.0.10:3000".into(),
                    preferred_ip: None,
                    enabled: true,
                },
            ],
            active_endpoint_id: Some("ep1".into()),
            mpv: MpvSettings {
                hdr_passthrough: true,
                audio_passthrough: true,
                deband: true,
                shader_preset: "anime4k-fast".into(),
                ..MpvSettings::default()
            },
            network: NetworkSettings {
                doh_enabled: true,
                doh_provider: "alidns".into(),
                ipv4_first: true,
            },
        };
        save_config(&path, &cfg).expect("save_config failed");
        let loaded = load_config(&path);
        assert_eq!(loaded, cfg);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_select_best_endpoint() {
        let probes = vec![
            EndpointHealth {
                endpoint_id: "slow".into(),
                name: "Slow".into(),
                url: "https://slow.example.com".into(),
                reachable: true,
                status_code: Some(200),
                latency_ms: Some(320),
                resolved_ip: None,
                error: None,
            },
            EndpointHealth {
                endpoint_id: "down".into(),
                name: "Down".into(),
                url: "https://down.example.com".into(),
                reachable: false,
                status_code: None,
                latency_ms: None,
                resolved_ip: None,
                error: Some("timeout".into()),
            },
            EndpointHealth {
                endpoint_id: "fast".into(),
                name: "Fast".into(),
                url: "http://100.64.0.2:3000".into(),
                reachable: true,
                status_code: Some(200),
                latency_ms: Some(28),
                resolved_ip: Some("100.64.0.2".into()),
                error: None,
            },
        ];
        let best = select_best_endpoint(&probes).expect("should pick fastest");
        assert_eq!(best.endpoint_id, "fast");
    }

    #[tokio::test]
    async fn test_probe_endpoint_loopback() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf).await;
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}";
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let ep = ServerEndpoint {
            id: "local".into(),
            name: "Local".into(),
            url: format!("http://127.0.0.1:{}", addr.port()),
            preferred_ip: None,
            enabled: true,
        };
        let net = NetworkSettings {
            doh_enabled: false,
            doh_provider: "alidns".into(),
            ipv4_first: true,
        };
        let health = probe_endpoint(&ep, &net).await;
        assert!(health.reachable, "expected reachable: {:?}", health);
        assert_eq!(health.status_code, Some(200));
        assert!(health.latency_ms.is_some());
    }
}
