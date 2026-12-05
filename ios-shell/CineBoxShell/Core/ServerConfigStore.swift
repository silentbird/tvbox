import Foundation

enum DohProvider: String, Codable, CaseIterable, Identifiable {
    case system
    case alidns
    case dnspod

    var id: String { rawValue }

    var label: String {
        switch self {
        case .system: return "系统默认 DNS"
        case .alidns: return "阿里 DoH (223.5.5.5)"
        case .dnspod: return "DNSPod DoH (119.29.29.29)"
        }
    }

    var jsonEndpoint: String? {
        switch self {
        case .system: return nil
        case .alidns: return "https://223.5.5.5/resolve"
        case .dnspod: return "https://1.12.12.12/resolve"
        }
    }
}

enum PlayerEnginePreference: String, Codable, CaseIterable, Identifiable {
    case auto
    case ksplayer
    case avplayer

    var id: String { rawValue }

    var label: String {
        switch self {
        case .auto: return "自动选择（推荐）"
        case .ksplayer: return "KSPlayer (FFmpeg 全格式)"
        case .avplayer: return "AVPlayer (原生 / 画中画)"
        }
    }

    var detail: String {
        switch self {
        case .auto:
            return "MKV / FLV / 网盘原画优先 KSPlayer 硬解，标准 HLS / MP4 可切换 AVPlayer 画中画"
        case .ksplayer:
            return "强制使用 FFmpeg + VideoToolbox 全格式硬解（支持 MKV / HDR / 杜比 / 多音轨 / 内封字幕）"
        case .avplayer:
            return "使用系统原生 AVPlayer（支持画中画 PiP、AirPlay，不支持 MKV/FLV 封装）"
        }
    }
}

struct ServerEndpoint: Codable, Equatable, Identifiable {
    var id: String
    var name: String
    var url: String
    var enabled: Bool

    init(
        id: String = UUID().uuidString,
        name: String,
        url: String,
        enabled: Bool = true
    ) {
        self.id = id
        self.name = name
        self.url = url
        self.enabled = enabled
    }
}

struct ServerConfig: Codable, Equatable {
    var endpoints: [ServerEndpoint]
    var activeEndpointId: String?
    var dohProvider: DohProvider
    var preferIpv4: Bool
    var preferredIps: [String: String]
    var playerEngine: PlayerEnginePreference

    init(
        endpoints: [ServerEndpoint] = [],
        activeEndpointId: String? = nil,
        dohProvider: DohProvider = .alidns,
        preferIpv4: Bool = true,
        preferredIps: [String: String] = [:],
        playerEngine: PlayerEnginePreference = .auto
    ) {
        self.endpoints = endpoints
        self.activeEndpointId = activeEndpointId
        self.dohProvider = dohProvider
        self.preferIpv4 = preferIpv4
        self.preferredIps = preferredIps
        self.playerEngine = playerEngine
    }

    func activeEndpoint() -> ServerEndpoint? {
        let enabledList = endpoints.filter { $0.enabled && !$0.url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard !enabledList.isEmpty else { return nil }
        if let activeId = activeEndpointId, let matched = enabledList.first(where: { $0.id == activeId }) {
            return matched
        }
        return enabledList.first
    }
}

final class ServerConfigStore {
    static let defaultKey = "cinebox_ios_shell_server_config_v1"

    private let defaults: UserDefaults
    private let storageKey: String
    private let lock = NSLock()

    init(defaults: UserDefaults = .standard, storageKey: String = ServerConfigStore.defaultKey) {
        self.defaults = defaults
        self.storageKey = storageKey
    }

    func load() -> ServerConfig {
        lock.lock()
        defer { lock.unlock() }
        guard let data = defaults.data(forKey: storageKey) else {
            return ServerConfig()
        }
        do {
            var decoded = try JSONDecoder().decode(ServerConfig.self, from: data)
            decoded.endpoints = decoded.endpoints.compactMap { ep in
                let normalized = Self.normalizeUrl(ep.url)
                guard !normalized.isEmpty else { return nil }
                return ServerEndpoint(
                    id: ep.id.isEmpty ? UUID().uuidString : ep.id,
                    name: ep.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? normalized : ep.name,
                    url: normalized,
                    enabled: ep.enabled
                )
            }
            return decoded
        } catch {
            return ServerConfig()
        }
    }

    func save(_ config: ServerConfig) {
        lock.lock()
        defer { lock.unlock() }
        var sanitized = config
        sanitized.endpoints = config.endpoints.compactMap { ep in
            let normalized = Self.normalizeUrl(ep.url)
            guard !normalized.isEmpty else { return nil }
            let trimmedName = ep.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return ServerEndpoint(
                id: ep.id.isEmpty ? UUID().uuidString : ep.id,
                name: trimmedName.isEmpty ? normalized : trimmedName,
                url: normalized,
                enabled: ep.enabled
            )
        }
        var cleanIps: [String: String] = [:]
        for (host, ip) in config.preferredIps {
            let h = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let v = ip.trimmingCharacters(in: .whitespacesAndNewlines)
            if !h.isEmpty && !v.isEmpty {
                cleanIps[h] = v
            }
        }
        sanitized.preferredIps = cleanIps
        if let data = try? JSONEncoder().encode(sanitized) {
            defaults.set(data, forKey: storageKey)
        }
    }

    func setActiveEndpoint(_ endpointId: String) {
        var current = load()
        guard current.endpoints.contains(where: { $0.id == endpointId }) else { return }
        current.activeEndpointId = endpointId
        save(current)
    }

    static func normalizeUrl(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        let lower = s.lowercased()
        if !lower.hasPrefix("http://") && !lower.hasPrefix("https://") {
            let isLocalOrIp = lower.hasPrefix("localhost")
                || lower.hasPrefix("127.")
                || lower.hasPrefix("10.")
                || lower.hasPrefix("192.168.")
                || lower.hasPrefix("100.")
                || lower.hasPrefix("[")
                || lower.range(of: #"^172\.(1[6-9]|2\d|3[0-1])\."#, options: .regularExpression) != nil
            s = (isLocalOrIp ? "http://" : "https://") + s
        }
        while s.hasSuffix("/") {
            s.removeLast()
        }
        return s
    }

    static func parsePreferredIpsText(_ text: String) -> [String: String] {
        var result: [String: String] = [:]
        for rawLine in text.components(separatedBy: .newlines) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty || line.hasPrefix("#") { continue }
            let sepIndex = line.firstIndex(of: "=") ?? line.firstIndex(of: " ")
            guard let idx = sepIndex else { continue }
            let host = String(line[..<idx]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let ip = String(line[line.index(after: idx)...]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !host.isEmpty && !ip.isEmpty {
                result[host] = ip
            }
        }
        return result
    }

    static func formatPreferredIpsText(_ map: [String: String]) -> String {
        map.keys.sorted().compactMap { host in
            guard let ip = map[host], !ip.isEmpty else { return nil }
            return "\(host)=\(ip)"
        }.joined(separator: "\n")
    }
}
