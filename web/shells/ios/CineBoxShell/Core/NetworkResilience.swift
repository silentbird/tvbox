import Foundation

struct EndpointDiagnostic: Identifiable, Equatable {
    let id: String
    let endpoint: ServerEndpoint
    let ok: Bool
    let httpCode: Int
    let dnsMs: Int
    let tcpMs: Int
    let tlsMs: Int
    let httpMs: Int
    let totalMs: Int
    let resolvedIps: [String]
    let error: String?

    init(
        endpoint: ServerEndpoint,
        ok: Bool,
        httpCode: Int = -1,
        dnsMs: Int = -1,
        tcpMs: Int = -1,
        tlsMs: Int = -1,
        httpMs: Int = -1,
        totalMs: Int = -1,
        resolvedIps: [String] = [],
        error: String? = nil
    ) {
        self.id = endpoint.id
        self.endpoint = endpoint
        self.ok = ok
        self.httpCode = httpCode
        self.dnsMs = dnsMs
        self.tcpMs = tcpMs
        self.tlsMs = tlsMs
        self.httpMs = httpMs
        self.totalMs = totalMs
        self.resolvedIps = resolvedIps
        self.error = error
    }

    func formatSummaryLine() -> String {
        let ipPart = resolvedIps.first.map { " [\($0)]" } ?? ""
        if ok {
            let tlsPart = tlsMs >= 0 ? " TLS:\(tlsMs)ms" : ""
            return "OK (\(httpCode))\(ipPart) · 总计 \(totalMs)ms (DNS:\(dnsMs)ms TCP:\(tcpMs)ms\(tlsPart) HTTP:\(httpMs)ms)"
        } else {
            return "不可达\(ipPart) · \(error ?? "HTTP \(httpCode)")"
        }
    }
}

struct EndpointSelectionResult {
    let best: ServerEndpoint?
    let diagnostics: [EndpointDiagnostic]
}

final class NetworkResilience {
    private let dohSession: URLSession

    init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 4.0
        cfg.timeoutIntervalForResource = 5.0
        cfg.waitsForConnectivity = false
        self.dohSession = URLSession(configuration: cfg)
    }

    func selectFastestEndpoint(config: ServerConfig) async -> EndpointSelectionResult {
        let candidates = config.endpoints.filter {
            $0.enabled && !$0.url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        guard !candidates.isEmpty else {
            return EndpointSelectionResult(best: nil, diagnostics: [])
        }

        let diagnostics: [EndpointDiagnostic] = await withTaskGroup(of: (Int, EndpointDiagnostic).self) { group in
            for (index, endpoint) in candidates.enumerated() {
                group.addTask {
                    let diag = await self.runDiagnostic(endpoint: endpoint, config: config, timeoutSec: 4.5)
                    return (index, diag)
                }
            }
            var collected: [(Int, EndpointDiagnostic)] = []
            for await item in group {
                collected.append(item)
            }
            return collected.sorted { $0.0 < $1.0 }.map { $0.1 }
        }

        let fastest = diagnostics
            .filter { $0.ok }
            .min { $0.totalMs < $1.totalMs }?
            .endpoint

        return EndpointSelectionResult(best: fastest, diagnostics: diagnostics)
    }

    func runDiagnostic(
        endpoint: ServerEndpoint,
        config: ServerConfig,
        timeoutSec: TimeInterval = 6.0
    ) async -> EndpointDiagnostic {
        let baseUrl = ServerConfigStore.normalizeUrl(endpoint.url)
        let healthUrl = "\(baseUrl)/api/health"
        let first = await probeSingleUrl(endpoint: endpoint, targetUrl: healthUrl, config: config, timeoutSec: timeoutSec)
        if first.ok {
            return first
        }
        if first.httpCode == 404 || first.httpCode == 405 {
            return await probeSingleUrl(endpoint: endpoint, targetUrl: "\(baseUrl)/", config: config, timeoutSec: timeoutSec)
        }
        return first
    }

    /// Resolve DNS via DoH (AliDNS / DNSPod JSON API) or preferred-IP override for diagnostics & logging.
    func resolveHost(_ host: String, config: ServerConfig) async -> [String] {
        let lower = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.isEmpty { return [] }

        if let override = config.preferredIps[lower], !override.isEmpty {
            return [override]
        }
        if lower == "localhost" || Self.isLiteralIp(lower) {
            return [lower]
        }
        guard let dohBase = config.dohProvider.jsonEndpoint else {
            return []
        }

        var ips: [String] = []
        if let v4 = await queryDohJson(base: dohBase, host: lower, recordType: "A") {
            ips.append(contentsOf: v4)
        }
        if !config.preferIpv4 || ips.isEmpty {
            if let v6 = await queryDohJson(base: dohBase, host: lower, recordType: "AAAA") {
                if config.preferIpv4 {
                    ips.append(contentsOf: v6)
                } else {
                    ips.insert(contentsOf: v6, at: 0)
                }
            }
        }
        return ips
    }

    private func queryDohJson(base: String, host: String, recordType: String) async -> [String]? {
        guard var components = URLComponents(string: base) else { return nil }
        components.queryItems = [
            URLQueryItem(name: "name", value: host),
            URLQueryItem(name: "type", value: recordType),
        ]
        guard let url = components.url else { return nil }

        var request = URLRequest(url: url)
        request.setValue("application/dns-json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 3.0

        do {
            let (data, response) = try await dohSession.data(for: request)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                return nil
            }
            guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let answers = json["Answer"] as? [[String: Any]] else {
                return nil
            }
            let expectedType = recordType == "A" ? 1 : 28
            return answers.compactMap { ans in
                let typeVal = ans["type"] as? Int
                guard typeVal == expectedType, let ip = ans["data"] as? String else { return nil }
                return ip.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        } catch {
            return nil
        }
    }

    private func probeSingleUrl(
        endpoint: ServerEndpoint,
        targetUrl: String,
        config: ServerConfig,
        timeoutSec: TimeInterval
    ) async -> EndpointDiagnostic {
        guard let url = URL(string: targetUrl) else {
            return EndpointDiagnostic(endpoint: endpoint, ok: false, error: "无效的 URL 地址")
        }

        var dohIps: [String] = []
        if let host = url.host, config.dohProvider != .system || config.preferredIps[host.lowercased()] != nil {
            dohIps = await resolveHost(host, config: config)
        }

        let collector = MetricsCollector()
        let sessionCfg = URLSessionConfiguration.ephemeral
        sessionCfg.timeoutIntervalForRequest = timeoutSec
        sessionCfg.timeoutIntervalForResource = timeoutSec
        sessionCfg.waitsForConnectivity = false
        sessionCfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData

        let session = URLSession(configuration: sessionCfg, delegate: collector, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("CineBox-iOS-Shell/1.0", forHTTPHeaderField: "User-Agent")
        request.timeoutInterval = timeoutSec

        let startTime = CFAbsoluteTimeGetCurrent()
        do {
            let (_, response) = try await session.data(for: request)
            let elapsedMs = max(1, Int(((CFAbsoluteTimeGetCurrent() - startTime) * 1000.0).rounded()))
            let httpCode = (response as? HTTPURLResponse)?.statusCode ?? -1
            let reachable = (200...399).contains(httpCode) || httpCode == 401 || httpCode == 403

            let m = collector.snapshot()
            var ips = m.remoteIps
            if ips.isEmpty {
                ips = dohIps
            }
            return EndpointDiagnostic(
                endpoint: endpoint,
                ok: reachable,
                httpCode: httpCode,
                dnsMs: max(0, m.dnsMs),
                tcpMs: max(0, m.tcpMs),
                tlsMs: m.tlsMs,
                httpMs: max(0, m.httpMs),
                totalMs: m.totalMs > 0 ? m.totalMs : elapsedMs,
                resolvedIps: ips,
                error: reachable ? nil : "HTTP \(httpCode)"
            )
        } catch {
            let elapsedMs = max(1, Int(((CFAbsoluteTimeGetCurrent() - startTime) * 1000.0).rounded()))
            let m = collector.snapshot()
            let ips = m.remoteIps.isEmpty ? dohIps : m.remoteIps
            return EndpointDiagnostic(
                endpoint: endpoint,
                ok: false,
                httpCode: -1,
                dnsMs: m.dnsMs,
                tcpMs: m.tcpMs,
                tlsMs: m.tlsMs,
                httpMs: m.httpMs,
                totalMs: elapsedMs,
                resolvedIps: ips,
                error: error.localizedDescription
            )
        }
    }

    static func isLiteralIp(_ host: String) -> Bool {
        if host.contains(":") { return true }
        return host.range(of: #"^\d{1,3}(\.\d{1,3}){3}$"#, options: .regularExpression) != nil
    }
}

private final class MetricsCollector: NSObject, URLSessionTaskDelegate {
    struct Snapshot {
        var dnsMs: Int = -1
        var tcpMs: Int = -1
        var tlsMs: Int = -1
        var httpMs: Int = -1
        var totalMs: Int = -1
        var remoteIps: [String] = []
    }

    private let lock = NSLock()
    private var lastSnapshot = Snapshot()

    func snapshot() -> Snapshot {
        lock.lock()
        defer { lock.unlock() }
        return lastSnapshot
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        guard let tx = metrics.transactionMetrics.last else { return }
        var snap = Snapshot()
        if let s = tx.domainLookupStartDate, let e = tx.domainLookupEndDate {
            snap.dnsMs = max(0, Int((e.timeIntervalSince(s) * 1000.0).rounded()))
        }
        if let s = tx.connectStartDate {
            let end = tx.secureConnectionStartDate ?? tx.connectEndDate
            if let e = end {
                snap.tcpMs = max(0, Int((e.timeIntervalSince(s) * 1000.0).rounded()))
            }
        }
        if let s = tx.secureConnectionStartDate, let e = tx.secureConnectionEndDate {
            snap.tlsMs = max(0, Int((e.timeIntervalSince(s) * 1000.0).rounded()))
        }
        if let s = tx.requestEndDate ?? tx.requestStartDate, let e = tx.responseStartDate {
            snap.httpMs = max(0, Int((e.timeIntervalSince(s) * 1000.0).rounded()))
        }
        snap.totalMs = max(1, Int((metrics.taskInterval.duration * 1000.0).rounded()))
        if let remoteAddr = tx.remoteAddress, !remoteAddr.isEmpty {
            snap.remoteIps = [remoteAddr]
        }

        lock.lock()
        lastSnapshot = snap
        lock.unlock()
    }
}
