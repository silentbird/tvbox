import Foundation
import Network
import Security

struct StreamRule: Equatable {
    let url: String
    let headers: [String: String]
    let createdAt: Date

    init(url: String, headers: [String: String] = [:], createdAt: Date = Date()) {
        self.url = url
        self.headers = headers
        self.createdAt = createdAt
    }
}

/// Lightweight localhost HTTP/1.1 streaming proxy (`127.0.0.1:<ephemeralPort>`)
/// powered by Apple's Network.framework + URLSessionDataDelegate streaming.
///
/// Features:
/// - `GET / HEAD / OPTIONS` + `/health` + `/stream?id=<token>`
/// - True chunk-by-chunk streaming (zero whole-file buffering) with `Range` / `206 Partial Content`
/// - Custom `Referer / User-Agent / Cookie / Origin / Authorization` header injection
/// - Full CORS response headers for zero-plugin, zero-VPS-traffic WKWebView & AVPlayer playback
/// - Automatic HLS (`.m3u8`) playlist URI rewriting so header-protected HLS segments play natively
final class LocalStreamProxy {
    static let maxRules = 512
    private static let maxHeaderBytes = 64 * 1024
    private static let maxPlaylistBytes = 4 * 1024 * 1024
    private static let defaultUserAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1"

    private let listenerQueue = DispatchQueue(label: "com.cinebox.shell.proxy.listener", qos: .userInitiated)
    private let connectionQueue = DispatchQueue(label: "com.cinebox.shell.proxy.conn", qos: .userInitiated, attributes: .concurrent)

    private let stateLock = NSLock()
    private var listener: NWListener?
    private var listenPort: UInt16 = 0
    private var isRunning = false
    private var lanListener: NWListener?
    private var lanListenPort: UInt16 = 0
    private var isLanRunning = false
    private var rules: [String: StreamRule] = [:]

    private let sessionDelegate: ProxySessionDelegate
    private let upstreamSession: URLSession
    private let configProvider: (() -> ServerConfig)?
    private let networkResilience: NetworkResilience?
    private weak var offlineStore: OfflineMediaStore?

    func setOfflineStore(_ store: OfflineMediaStore?) {
        stateLock.lock()
        offlineStore = store
        stateLock.unlock()
    }

    init(
        configProvider: (() -> ServerConfig)? = nil,
        networkResilience: NetworkResilience? = nil
    ) {
        self.configProvider = configProvider
        self.networkResilience = networkResilience
        let delegate = ProxySessionDelegate()
        self.sessionDelegate = delegate

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 0
        cfg.httpMaximumConnectionsPerHost = 12
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        cfg.urlCache = nil
        cfg.httpCookieAcceptPolicy = .never
        cfg.httpShouldSetCookies = false

        let opQueue = OperationQueue()
        opQueue.name = "com.cinebox.shell.proxy.urlsession"
        opQueue.maxConcurrentOperationCount = 16
        self.upstreamSession = URLSession(configuration: cfg, delegate: delegate, delegateQueue: opQueue)
    }

    deinit {
        stop()
        upstreamSession.invalidateAndCancel()
    }

    @discardableResult
    func start(preferredPort: UInt16 = 0) -> UInt16 {
        stateLock.lock()
        if isRunning && listenPort > 0 {
            let existing = listenPort
            stateLock.unlock()
            return existing
        }
        stateLock.unlock()

        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let nwPort: NWEndpoint.Port = preferredPort > 0 ? (NWEndpoint.Port(rawValue: preferredPort) ?? .any) : .any
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: nwPort)

        guard let newListener = try? NWListener(using: params) else {
            if preferredPort != 0 {
                return start(preferredPort: 0)
            }
            return 0
        }

        let readySem = DispatchSemaphore(value: 0)
        var resolvedPort: UInt16 = 0
        var signaled = false
        let signalOnce = {
            if !signaled {
                signaled = true
                readySem.signal()
            }
        }

        newListener.stateUpdateHandler = { [weak self] state in
            guard let self else {
                signalOnce()
                return
            }
            switch state {
            case .ready:
                resolvedPort = newListener.port?.rawValue ?? 0
                self.stateLock.lock()
                self.listenPort = resolvedPort
                self.isRunning = resolvedPort > 0
                self.stateLock.unlock()
                signalOnce()
            case .failed, .cancelled:
                self.stateLock.lock()
                if self.listener === newListener {
                    self.isRunning = false
                }
                self.stateLock.unlock()
                signalOnce()
            default:
                break
            }
        }

        newListener.newConnectionHandler = { [weak self] connection in
            self?.handleConnection(connection)
        }

        stateLock.lock()
        listener?.cancel()
        listener = newListener
        stateLock.unlock()

        newListener.start(queue: listenerQueue)
        _ = readySem.wait(timeout: .now() + 3.0)

        if resolvedPort == 0 && preferredPort != 0 {
            newListener.cancel()
            return start(preferredPort: 0)
        }
        return resolvedPort
    }

    func stop() {
        stateLock.lock()
        let currentListener = listener
        listener = nil
        isRunning = false
        listenPort = 0
        let currentLanListener = lanListener
        lanListener = nil
        isLanRunning = false
        lanListenPort = 0
        stateLock.unlock()
        currentListener?.cancel()
        currentLanListener?.cancel()
    }

    /// Starts an on-demand LAN-accessible HTTP relay listener (0.0.0.0:<ephemeralPort>)
    /// strictly for DLNA TV casting when upstream requires custom headers or loopback proxying.
    @discardableResult
    func startLanRelay(preferredPort: UInt16 = 0) -> UInt16 {
        stateLock.lock()
        if isLanRunning && lanListenPort > 0 {
            let existing = lanListenPort
            stateLock.unlock()
            return existing
        }
        stateLock.unlock()

        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let nwPort: NWEndpoint.Port = preferredPort > 0 ? (NWEndpoint.Port(rawValue: preferredPort) ?? .any) : .any

        guard let newListener = try? NWListener(using: params, on: nwPort) else {
            if preferredPort != 0 {
                return startLanRelay(preferredPort: 0)
            }
            return 0
        }

        let readySem = DispatchSemaphore(value: 0)
        var resolvedPort: UInt16 = 0
        var signaled = false
        let signalOnce = {
            if !signaled {
                signaled = true
                readySem.signal()
            }
        }

        newListener.stateUpdateHandler = { [weak self] state in
            guard let self else {
                signalOnce()
                return
            }
            switch state {
            case .ready:
                resolvedPort = newListener.port?.rawValue ?? 0
                self.stateLock.lock()
                self.lanListenPort = resolvedPort
                self.isLanRunning = resolvedPort > 0
                self.stateLock.unlock()
                signalOnce()
            case .failed, .cancelled:
                self.stateLock.lock()
                if self.lanListener === newListener {
                    self.isLanRunning = false
                }
                self.stateLock.unlock()
                signalOnce()
            default:
                break
            }
        }

        newListener.newConnectionHandler = { [weak self] connection in
            self?.handleConnection(connection)
        }

        stateLock.lock()
        lanListener?.cancel()
        lanListener = newListener
        stateLock.unlock()

        newListener.start(queue: listenerQueue)
        _ = readySem.wait(timeout: .now() + 3.0)

        if resolvedPort == 0 && preferredPort != 0 {
            newListener.cancel()
            return startLanRelay(preferredPort: 0)
        }
        return resolvedPort
    }

    func stopLanRelay() {
        stateLock.lock()
        let current = lanListener
        lanListener = nil
        isLanRunning = false
        lanListenPort = 0
        stateLock.unlock()
        current?.cancel()
    }

    @discardableResult
    func ensureLanRelayRunning() -> UInt16 {
        stateLock.lock()
        let running = isLanRunning
        let port = lanListenPort
        stateLock.unlock()
        if running && port > 0 {
            return port
        }
        return startLanRelay(preferredPort: port)
    }

    /// Call on foreground resume because iOS may suspend idle listening sockets in background.
    @discardableResult
    func ensureRunning() -> UInt16 {
        stateLock.lock()
        let running = isRunning
        let port = listenPort
        let hadLan = lanListener != nil
        let oldLanPort = lanListenPort
        let lanRunning = isLanRunning
        stateLock.unlock()
        if hadLan && !lanRunning {
            _ = startLanRelay(preferredPort: oldLanPort)
        }
        if running && port > 0 {
            return port
        }
        return start(preferredPort: port)
    }

    func getPort() -> UInt16 {
        ensureRunning()
    }

    func getBaseUrl() -> String {
        "http://127.0.0.1:\(getPort())"
    }

    func registerRule(url: String, headers: [String: String] = [:]) -> String {
        let port = getPort()
        let token = storeRule(url: url, headers: headers)
        return "http://127.0.0.1:\(port)/stream?id=\(token)"
    }

    /// Registers a stream rule and exposes a TV-friendly LAN URL (`http://<wifi-ip>:<lanPort>/stream/<token>.<ext>`).
    func registerLanRule(url: String, headers: [String: String] = [:]) -> String? {
        guard let lanIp = Self.localWiFiIPv4Address(), !lanIp.isEmpty else {
            return nil
        }
        let lanPort = ensureLanRelayRunning()
        guard lanPort > 0 else { return nil }
        let token = storeRule(url: url, headers: headers)
        let ext = Self.inferStreamExtension(for: url)
        return "http://\(lanIp):\(lanPort)/stream/\(token).\(ext)"
    }

    /// Unwraps a local loopback proxy URL back to its underlying upstream StreamRule when available.
    func unwrapLocalRule(from urlString: String) -> StreamRule? {
        guard let parsed = URL(string: urlString),
              let host = parsed.host?.lowercased(),
              host == "127.0.0.1" || host == "localhost" else {
            return nil
        }
        let (_, query) = Self.splitPathAndQuery(parsed.path + (parsed.query.map { "?\($0)" } ?? ""))
        if let token = Self.extractStreamToken(path: parsed.path, query: query) {
            return getRule(token: token)
        }
        return nil
    }

    private func storeRule(url: String, headers: [String: String]) -> String {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased())

        stateLock.lock()
        pruneOldRulesLocked()
        rules[token] = StreamRule(url: trimmed, headers: headers)
        stateLock.unlock()

        return token
    }

    static func inferStreamExtension(for urlString: String) -> String {
        let lowerPath = (URL(string: urlString)?.path ?? urlString).lowercased()
        if lowerPath.contains(".m3u8") || lowerPath.contains("m3u8") { return "m3u8" }
        if lowerPath.hasSuffix(".mkv") { return "mkv" }
        if lowerPath.hasSuffix(".ts") { return "ts" }
        if lowerPath.hasSuffix(".flv") { return "flv" }
        if lowerPath.hasSuffix(".webm") { return "webm" }
        if lowerPath.hasSuffix(".mov") { return "mov" }
        return "mp4"
    }

    static func extractStreamToken(path: String, query: [String: String]) -> String? {
        if path == "/stream", let token = query["id"], !token.isEmpty {
            return token
        }
        if path.hasPrefix("/stream/") {
            let suffix = String(path.dropFirst("/stream/".count))
            let rawToken = suffix.split(separator: ".").first.map(String.init) ?? suffix
            if !rawToken.isEmpty {
                return rawToken
            }
        }
        return nil
    }

    static func localWiFiIPv4Address() -> String? {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let firstAddr = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }

        var preferred: String?
        var fallback: String?

        var ptr: UnsafeMutablePointer<ifaddrs>? = firstAddr
        while let current = ptr {
            let flags = Int32(current.pointee.ifa_flags)
            let isUp = (flags & IFF_UP) != 0
            let isRunning = (flags & IFF_RUNNING) != 0
            let isLoopback = (flags & IFF_LOOPBACK) != 0
            if isUp && isRunning && !isLoopback,
               let addr = current.pointee.ifa_addr,
               addr.pointee.sa_family == UInt8(AF_INET) {
                var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                let res = getnameinfo(
                    addr,
                    socklen_t(addr.pointee.sa_len),
                    &hostname,
                    socklen_t(hostname.count),
                    nil,
                    0,
                    NI_NUMERICHOST
                )
                if res == 0 {
                    let ip = String(cString: hostname)
                    let ifName = String(cString: current.pointee.ifa_name)
                    if !ip.hasPrefix("169.254.") {
                        if ifName == "en0" {
                            preferred = ip
                            break
                        } else if ifName.hasPrefix("en") && preferred == nil {
                            preferred = ip
                        } else if fallback == nil {
                            fallback = ip
                        }
                    }
                }
            }
            ptr = current.pointee.ifa_next
        }
        return preferred ?? fallback
    }

    func getRule(token: String) -> StreamRule? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return rules[token]
    }

    var ruleCount: Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return rules.count
    }

    private func pruneOldRulesLocked() {
        guard rules.count >= Self.maxRules else { return }
        let sorted = rules.sorted { $0.value.createdAt < $1.value.createdAt }
        let dropCount = max(32, rules.count - Self.maxRules + 32)
        for item in sorted.prefix(dropCount) {
            rules.removeValue(forKey: item.key)
        }
    }

    // MARK: - Connection Handling

    private func handleConnection(_ connection: NWConnection) {
        connection.start(queue: connectionQueue)
        receiveRequestHeaders(on: connection, buffer: Data())
    }

    private func receiveRequestHeaders(on connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            if error != nil {
                connection.cancel()
                return
            }
            var nextBuffer = buffer
            if let data {
                nextBuffer.append(data)
            }
            if let headerRange = nextBuffer.range(of: Data("\r\n\r\n".utf8)) {
                let headerData = nextBuffer[..<headerRange.lowerBound]
                self.dispatchRequest(headerData: Data(headerData), connection: connection)
                return
            }
            if isComplete || nextBuffer.count > Self.maxHeaderBytes {
                if !nextBuffer.isEmpty {
                    self.dispatchRequest(headerData: nextBuffer, connection: connection)
                } else {
                    connection.cancel()
                }
                return
            }
            self.receiveRequestHeaders(on: connection, buffer: nextBuffer)
        }
    }

    private func dispatchRequest(headerData: Data, connection: NWConnection) {
        guard let rawText = String(data: headerData, encoding: .isoLatin1) else {
            sendSimpleResponse(connection: connection, code: 400, reason: "Bad Request", body: "Invalid request encoding")
            return
        }

        let lines = rawText.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else {
            sendSimpleResponse(connection: connection, code: 400, reason: "Bad Request", body: "Empty request")
            return
        }

        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else {
            sendSimpleResponse(connection: connection, code: 400, reason: "Bad Request", body: "Invalid request line")
            return
        }

        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])

        var clientHeaders: [String: String] = [:]
        for line in lines.dropFirst() {
            if line.isEmpty { break }
            if let colon = line.firstIndex(of: ":") {
                let key = String(line[..<colon]).trimmingCharacters(in: .whitespaces).lowercased()
                let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                if !key.isEmpty {
                    clientHeaders[key] = value
                }
            }
        }

        if method == "OPTIONS" {
            sendCorsPreflight(connection: connection)
            return
        }

        let (path, query) = Self.splitPathAndQuery(rawTarget)

        if path == "/health" {
            let body = "{\"ok\":true,\"port\":\(getPort()),\"rules\":\(ruleCount)}"
            sendSimpleResponse(connection: connection, code: 200, reason: "OK", body: body, contentType: "application/json")
            return
        }

        if path.hasPrefix("/local/") {
            guard method == "GET" || method == "HEAD" else {
                sendSimpleResponse(connection: connection, code: 405, reason: "Method Not Allowed", body: "Only GET/HEAD/OPTIONS supported")
                return
            }
            let suffix = String(path.dropFirst("/local/".count))
            let rawId = suffix.split(separator: ".").first.map(String.init) ?? suffix
            serveLocalOfflineFile(method: method, id: rawId, clientHeaders: clientHeaders, connection: connection)
            return
        }

        guard path == "/stream" || path.hasPrefix("/stream/") else {
            sendSimpleResponse(connection: connection, code: 404, reason: "Not Found", body: "Unknown route")
            return
        }

        guard method == "GET" || method == "HEAD" else {
            sendSimpleResponse(connection: connection, code: 405, reason: "Method Not Allowed", body: "Only GET/HEAD/OPTIONS supported")
            return
        }

        guard let token = Self.extractStreamToken(path: path, query: query), !token.isEmpty else {
            sendSimpleResponse(connection: connection, code: 400, reason: "Bad Request", body: "Missing stream id")
            return
        }

        guard let rule = getRule(token: token) else {
            sendSimpleResponse(connection: connection, code: 404, reason: "Not Found", body: "Stream rule not found or expired")
            return
        }

        proxyUpstream(method: method, rule: rule, clientHeaders: clientHeaders, connection: connection)
    }

    private func serveLocalOfflineFile(
        method: String,
        id: String,
        clientHeaders: [String: String],
        connection: NWConnection
    ) {
        stateLock.lock()
        let store = offlineStore
        stateLock.unlock()

        guard let info = store?.fileInfo(for: id),
              let handle = try? FileHandle(forReadingFrom: info.fileUrl) else {
            sendSimpleResponse(connection: connection, code: 404, reason: "Not Found", body: "Offline file not found")
            return
        }

        let totalSize = info.bytes
        guard totalSize > 0 else {
            try? handle.close()
            sendSimpleResponse(connection: connection, code: 404, reason: "Not Found", body: "Empty offline file")
            return
        }

        var start: Int64 = 0
        var end: Int64 = totalSize - 1
        var isPartial = false

        if let rangeHeader = clientHeaders["range"], rangeHeader.lowercased().hasPrefix("bytes=") {
            let spec = rangeHeader.dropFirst("bytes=".count).split(separator: ",").first.map(String.init) ?? ""
            let bounds = spec.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
            if bounds.count == 2 {
                if bounds[0].isEmpty, let suffixLen = Int64(bounds[1]), suffixLen > 0 {
                    start = max(0, totalSize - suffixLen)
                    end = totalSize - 1
                    isPartial = true
                } else if let s = Int64(bounds[0]), s >= 0 {
                    if s >= totalSize {
                        try? handle.close()
                        let resp = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */\(totalSize)\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                        connection.send(content: Data(resp.utf8), completion: .contentProcessed { _ in connection.cancel() })
                        return
                    }
                    start = s
                    if !bounds[1].isEmpty, let e = Int64(bounds[1]) {
                        end = min(totalSize - 1, max(start, e))
                    } else {
                        end = totalSize - 1
                    }
                    isPartial = true
                }
            }
        }

        let contentLength = end - start + 1
        var header = isPartial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n"
        header += "Content-Type: \(info.mimeType)\r\n"
        header += "Content-Length: \(contentLength)\r\n"
        header += "Accept-Ranges: bytes\r\n"
        if isPartial {
            header += "Content-Range: bytes \(start)-\(end)/\(totalSize)\r\n"
        }
        header += "Cache-Control: private, max-age=3600\r\n"
        header += "Access-Control-Allow-Origin: *\r\n"
        header += "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
        header += "Access-Control-Allow-Headers: Range, Origin, Accept, Content-Type\r\n"
        header += "Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, Content-Type\r\n"
        header += "Connection: close\r\n\r\n"

        if method == "HEAD" {
            try? handle.close()
            connection.send(content: Data(header.utf8), completion: .contentProcessed { _ in connection.cancel() })
            return
        }

        do {
            try handle.seek(toOffset: UInt64(start))
        } catch {
            try? handle.close()
            sendSimpleResponse(connection: connection, code: 500, reason: "Internal Server Error", body: "Seek failed")
            return
        }

        connection.send(content: Data(header.utf8), completion: .contentProcessed { [weak self] error in
            if error != nil {
                try? handle.close()
                connection.cancel()
                return
            }
            self?.streamLocalFileChunk(handle: handle, remaining: contentLength, connection: connection)
        })
    }

    private func streamLocalFileChunk(handle: FileHandle, remaining: Int64, connection: NWConnection) {
        guard remaining > 0 else {
            try? handle.close()
            connection.cancel()
            return
        }
        let readLen = Int(min(remaining, 64 * 1024))
        let chunk = (try? handle.read(upToCount: readLen)) ?? Data()
        if chunk.isEmpty {
            try? handle.close()
            connection.cancel()
            return
        }
        let nextRemaining = remaining - Int64(chunk.count)
        connection.send(content: chunk, completion: .contentProcessed { [weak self] error in
            if error != nil || nextRemaining <= 0 {
                try? handle.close()
                connection.cancel()
                return
            }
            self?.streamLocalFileChunk(handle: handle, remaining: nextRemaining, connection: connection)
        })
    }

    private func proxyUpstream(
        method: String,
        rule: StreamRule,
        clientHeaders: [String: String],
        connection: NWConnection
    ) {
        guard let targetUrl = URL(string: rule.url) else {
            sendSimpleResponse(connection: connection, code: 400, reason: "Bad Request", body: "Invalid upstream URL")
            return
        }

        // If user configured an explicit preferred IP for this host, dial it directly (preserving TLS SNI & Host header)
        if let host = targetUrl.host?.lowercased(),
           let config = configProvider?(),
           let preferredIp = config.preferredIps[host],
           !preferredIp.isEmpty {
            proxyUpstreamViaDirectIp(
                method: method,
                targetUrl: targetUrl,
                resolvedIp: preferredIp,
                rule: rule,
                clientHeaders: clientHeaders,
                connection: connection,
                redirectsRemaining: 5
            )
            return
        }

        var request = URLRequest(url: targetUrl)
        request.httpMethod = method
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData

        // Forward safe conditional & Range headers from WKWebView / AVPlayer
        let forwardKeys = ["range", "if-range", "if-none-match", "if-modified-since", "accept"]
        for key in forwardKeys {
            if let value = clientHeaders[key], !value.isEmpty {
                request.setValue(value, forHTTPHeaderField: key)
            }
        }

        // Inject custom rule headers (Referer, User-Agent, Cookie, Origin, Authorization, etc.)
        var hasUserAgent = false
        for (rawKey, value) in rule.headers {
            let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if key.isEmpty || value.isEmpty { continue }
            let lower = key.lowercased()
            if lower == "host" || lower == "content-length" || lower == "accept-encoding" {
                continue
            }
            if lower == "user-agent" {
                hasUserAgent = true
            }
            request.setValue(value, forHTTPHeaderField: key)
        }

        if !hasUserAgent {
            let ua = clientHeaders["user-agent"] ?? Self.defaultUserAgent
            request.setValue(ua, forHTTPHeaderField: "User-Agent")
        }
        // Prevent transparent gzip compression breaking Content-Length / Range byte offsets
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")

        let task = upstreamSession.dataTask(with: request)
        let relay = StreamRelay(
            proxy: self,
            method: method,
            rule: rule,
            clientHeaders: clientHeaders,
            connection: connection,
            task: task
        )
        sessionDelegate.register(relay: relay, for: task)

        connection.stateUpdateHandler = { state in
            switch state {
            case .cancelled, .failed:
                relay.cancelFromClient()
            default:
                break
            }
        }

        task.resume()
    }

    /// Fallback called when URLSession hits a DNS failure and DoH is configured.
    fileprivate func attemptDohFallback(
        method: String,
        rule: StreamRule,
        clientHeaders: [String: String],
        connection: NWConnection,
        onUnavailable: @escaping () -> Void
    ) {
        guard let config = configProvider?(),
              config.dohProvider != .system,
              let resilience = networkResilience,
              let targetUrl = URL(string: rule.url),
              let host = targetUrl.host,
              !NetworkResilience.isLiteralIp(host) else {
            onUnavailable()
            return
        }

        Task { [weak self] in
            guard let self else {
                onUnavailable()
                return
            }
            let ips = await resilience.resolveHost(host, config: config)
            guard let chosenIp = ips.first, !chosenIp.isEmpty else {
                onUnavailable()
                return
            }
            self.proxyUpstreamViaDirectIp(
                method: method,
                targetUrl: targetUrl,
                resolvedIp: chosenIp,
                rule: rule,
                clientHeaders: clientHeaders,
                connection: connection,
                redirectsRemaining: 5
            )
        }
    }

    /// Direct IP TCP/TLS HTTP/1.1 streaming relay preserving original `Host` header and TLS SNI.
    /// Used for explicit preferred-IP overrides (e.g. Cloudflare preferred IPs) and DoH DNS-failure fallback.
    private func proxyUpstreamViaDirectIp(
        method: String,
        targetUrl: URL,
        resolvedIp: String,
        rule: StreamRule,
        clientHeaders: [String: String],
        connection: NWConnection,
        redirectsRemaining: Int
    ) {
        let isHttps = targetUrl.scheme?.lowercased() == "https"
        let portNum = UInt16(targetUrl.port ?? (isHttps ? 443 : 80))
        guard let host = targetUrl.host,
              let nwPort = NWEndpoint.Port(rawValue: portNum) else {
            sendSimpleResponse(connection: connection, code: 400, reason: "Bad Request", body: "Invalid direct-IP target")
            return
        }

        let params: NWParameters
        if isHttps {
            let tlsOpts = NWProtocolTLS.Options()
            sec_protocol_options_set_tls_server_name(tlsOpts.securityProtocolOptions, host)
            params = NWParameters(tls: tlsOpts, tcp: NWProtocolTCP.Options())
        } else {
            params = NWParameters.tcp
        }

        let upstream = NWConnection(host: NWEndpoint.Host(resolvedIp), port: nwPort, using: params)

        var pathWithQuery = targetUrl.path.isEmpty ? "/" : targetUrl.path
        if let q = targetUrl.query, !q.isEmpty {
            pathWithQuery += "?\(q)"
        }
        let hostHeader = targetUrl.port != nil ? "\(host):\(portNum)" : host

        var reqText = "\(method) \(pathWithQuery) HTTP/1.1\r\n"
        reqText += "Host: \(hostHeader)\r\n"
        reqText += "Connection: close\r\n"
        reqText += "Accept-Encoding: identity\r\n"

        let forwardKeys = ["range", "if-range", "if-none-match", "if-modified-since", "accept"]
        for key in forwardKeys {
            if let value = clientHeaders[key], !value.isEmpty {
                reqText += "\(key): \(value)\r\n"
            }
        }

        var hasUserAgent = false
        for (rawKey, value) in rule.headers {
            let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if key.isEmpty || value.isEmpty { continue }
            let lower = key.lowercased()
            if lower == "host" || lower == "content-length" || lower == "accept-encoding" || lower == "connection" {
                continue
            }
            if lower == "user-agent" { hasUserAgent = true }
            reqText += "\(key): \(value)\r\n"
        }
        if !hasUserAgent {
            reqText += "User-Agent: \(clientHeaders["user-agent"] ?? Self.defaultUserAgent)\r\n"
        }
        reqText += "\r\n"

        connection.stateUpdateHandler = { state in
            if case .cancelled = state { upstream.cancel() }
            if case .failed = state { upstream.cancel() }
        }

        let stateLock = NSLock()
        var headerParsed = false
        var headerBuf = Data()
        var isRedirecting = false

        func pumpUpstream() {
            upstream.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
                guard let self else {
                    upstream.cancel()
                    connection.cancel()
                    return
                }
                if let error {
                    stateLock.lock()
                    let sent = headerParsed
                    stateLock.unlock()
                    upstream.cancel()
                    if !sent {
                        self.sendSimpleResponse(connection: connection, code: 502, reason: "Bad Gateway", body: "Direct-IP error: \(error.localizedDescription)")
                    } else {
                        connection.cancel()
                    }
                    return
                }

                if let data, !data.isEmpty {
                    stateLock.lock()
                    let parsed = headerParsed
                    stateLock.unlock()

                    if !parsed {
                        headerBuf.append(data)
                        if let sep = headerBuf.range(of: Data("\r\n\r\n".utf8)) {
                            let rawHead = String(data: headerBuf[..<sep.lowerBound], encoding: .isoLatin1) ?? ""
                            let remainder = Data(headerBuf[sep.upperBound...])
                            headerBuf.removeAll(keepingCapacity: false)

                            let headLines = rawHead.components(separatedBy: "\r\n")
                            let statusLine = headLines.first ?? "HTTP/1.1 200 OK"
                            let statusParts = statusLine.split(separator: " ")
                            let statusCode = statusParts.count >= 2 ? (Int(statusParts[1]) ?? 200) : 200

                            var respHeaders: [(String, String)] = []
                            var location: String?
                            for line in headLines.dropFirst() {
                                if let colon = line.firstIndex(of: ":") {
                                    let k = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                                    let v = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                                    if k.caseInsensitiveCompare("Location") == .orderedSame {
                                        location = v
                                    }
                                    respHeaders.append((k, v))
                                }
                            }

                            // Follow 301/302/307/308 redirects seamlessly
                            if [301, 302, 303, 307, 308].contains(statusCode),
                               let loc = location,
                               redirectsRemaining > 0,
                               let nextUrl = URL(string: loc, relativeTo: targetUrl)?.absoluteURL {
                                stateLock.lock()
                                isRedirecting = true
                                stateLock.unlock()
                                upstream.cancel()
                                let nextRule = StreamRule(url: nextUrl.absoluteString, headers: rule.headers)
                                self.proxyUpstream(method: method, rule: nextRule, clientHeaders: clientHeaders, connection: connection)
                                return
                            }

                            var outHead = "HTTP/1.1 \(statusCode) \(Self.defaultReasonPhrase(statusCode))\r\n"
                            outHead += "Access-Control-Allow-Origin: *\r\n"
                            outHead += "Access-Control-Expose-Headers: *\r\n"
                            outHead += "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
                            outHead += "Access-Control-Allow-Headers: *\r\n"
                            outHead += "Connection: close\r\n"

                            let allowed = Set([
                                "content-type", "content-length", "content-range", "accept-ranges",
                                "etag", "last-modified", "cache-control", "content-disposition", "transfer-encoding",
                            ])
                            var hasAcceptRanges = false
                            for (k, v) in respHeaders {
                                let lower = k.lowercased()
                                if allowed.contains(lower) {
                                    if lower == "accept-ranges" { hasAcceptRanges = true }
                                    outHead += "\(k): \(v)\r\n"
                                }
                            }
                            if !hasAcceptRanges {
                                outHead += "Accept-Ranges: bytes\r\n"
                            }
                            outHead += "\r\n"

                            stateLock.lock()
                            headerParsed = true
                            stateLock.unlock()

                            var initial = Data(outHead.utf8)
                            if method != "HEAD" && !remainder.isEmpty {
                                initial.append(remainder)
                            }
                            connection.send(content: initial, completion: .contentProcessed { sendErr in
                                if sendErr != nil || method == "HEAD" {
                                    upstream.cancel()
                                    connection.cancel()
                                }
                            })
                        }
                    } else if method != "HEAD" {
                        connection.send(content: data, completion: .contentProcessed { sendErr in
                            if sendErr != nil {
                                upstream.cancel()
                                connection.cancel()
                            }
                        })
                    }
                }

                stateLock.lock()
                let redirecting = isRedirecting
                stateLock.unlock()
                if redirecting { return }

                if isComplete {
                    upstream.cancel()
                    connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
                        connection.cancel()
                    })
                } else {
                    pumpUpstream()
                }
            }
        }

        upstream.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                upstream.send(content: Data(reqText.utf8), completion: .contentProcessed { sendErr in
                    if let sendErr {
                        upstream.cancel()
                        self?.sendSimpleResponse(connection: connection, code: 502, reason: "Bad Gateway", body: "Direct-IP send failed: \(sendErr.localizedDescription)")
                    } else {
                        pumpUpstream()
                    }
                })
            case .failed(let err):
                upstream.cancel()
                self?.sendSimpleResponse(connection: connection, code: 502, reason: "Bad Gateway", body: "Direct-IP connect failed: \(err.localizedDescription)")
            default:
                break
            }
        }

        upstream.start(queue: connectionQueue)
    }

    // MARK: - HLS Playlist Rewriting

    fileprivate func rewriteHlsPlaylistIfNeeded(
        _ rawText: String,
        baseUrl: URL,
        headers: [String: String],
        requestHost: String? = nil
    ) -> String {
        let lines = rawText.components(separatedBy: .newlines)
        var rewritten: [String] = []
        rewritten.reserveCapacity(lines.count)
        let hostPrefix = resolvedProxyOrigin(requestHost: requestHost)

        for rawLine in lines {
            let line = rawLine.trimmingCharacters(in: CharacterSet(charactersIn: "\r"))
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                rewritten.append(line)
                continue
            }

            if trimmed.hasPrefix("#") {
                // Rewrite URI="..." inside #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF
                if trimmed.contains("URI=\"") {
                    let updated = rewriteQuotedUris(in: line, baseUrl: baseUrl, headers: headers, hostPrefix: hostPrefix)
                    rewritten.append(updated)
                } else {
                    rewritten.append(line)
                }
                continue
            }

            if let resolved = URL(string: trimmed, relativeTo: baseUrl)?.absoluteURL,
               let scheme = resolved.scheme?.lowercased(),
               scheme == "http" || scheme == "https" {
                let proxied = registerRuleWithOrigin(url: resolved.absoluteString, headers: headers, hostPrefix: hostPrefix)
                rewritten.append(proxied)
            } else {
                rewritten.append(line)
            }
        }

        return rewritten.joined(separator: "\n")
    }

    private func resolvedProxyOrigin(requestHost: String?) -> String {
        if let rawHost = requestHost?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawHost.isEmpty,
           !rawHost.contains("/"),
           !rawHost.contains(" ") {
            return "http://\(rawHost)"
        }
        return "http://127.0.0.1:\(getPort())"
    }

    private func registerRuleWithOrigin(url: String, headers: [String: String], hostPrefix: String) -> String {
        let token = storeRule(url: url, headers: headers)
        if hostPrefix.hasPrefix("http://127.0.0.1:") || hostPrefix.hasPrefix("http://localhost:") {
            return "\(hostPrefix)/stream?id=\(token)"
        }
        let ext = Self.inferStreamExtension(for: url)
        return "\(hostPrefix)/stream/\(token).\(ext)"
    }

    private func rewriteQuotedUris(in line: String, baseUrl: URL, headers: [String: String], hostPrefix: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: #"URI="([^"]+)""#, options: []) else {
            return line
        }
        let nsLine = line as NSString
        let matches = regex.matches(in: line, range: NSRange(location: 0, length: nsLine.length))
        guard !matches.isEmpty else { return line }

        var result = line
        for match in matches.reversed() {
            guard match.numberOfRanges >= 2 else { continue }
            let uriRange = match.range(at: 1)
            let rawUri = nsLine.substring(with: uriRange)
            if let resolved = URL(string: rawUri, relativeTo: baseUrl)?.absoluteURL,
               let scheme = resolved.scheme?.lowercased(),
               scheme == "http" || scheme == "https",
               let swiftRange = Range(uriRange, in: result) {
                let proxied = registerRuleWithOrigin(url: resolved.absoluteString, headers: headers, hostPrefix: hostPrefix)
                result.replaceSubrange(swiftRange, with: proxied)
            }
        }
        return result
    }

    // MARK: - HTTP Response Helpers

    fileprivate func sendCorsPreflight(connection: NWConnection) {
        let resp =
            "HTTP/1.1 204 No Content\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n" +
            "Access-Control-Allow-Headers: Range, Origin, Accept, Content-Type, Authorization, *\r\n" +
            "Access-Control-Expose-Headers: *\r\n" +
            "Access-Control-Max-Age: 86400\r\n" +
            "Connection: close\r\n\r\n"
        let data = Data(resp.utf8)
        connection.send(content: data, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    fileprivate func sendSimpleResponse(
        connection: NWConnection,
        code: Int,
        reason: String,
        body: String,
        contentType: String = "text/plain; charset=utf-8"
    ) {
        let bodyData = Data(body.utf8)
        let headers =
            "HTTP/1.1 \(code) \(reason)\r\n" +
            "Content-Type: \(contentType)\r\n" +
            "Content-Length: \(bodyData.count)\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Expose-Headers: *\r\n" +
            "Connection: close\r\n\r\n"
        var full = Data(headers.utf8)
        full.append(bodyData)
        connection.send(content: full, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    static func splitPathAndQuery(_ rawTarget: String) -> (String, [String: String]) {
        guard let qIndex = rawTarget.firstIndex(of: "?") else {
            return (rawTarget, [:])
        }
        let path = String(rawTarget[..<qIndex])
        let queryString = String(rawTarget[rawTarget.index(after: qIndex)...])
        var map: [String: String] = [:]
        for pair in queryString.split(separator: "&") {
            guard let eq = pair.firstIndex(of: "=") else { continue }
            let rawK = String(pair[..<eq]).replacingOccurrences(of: "+", with: " ")
            let rawV = String(pair[pair.index(after: eq)...]).replacingOccurrences(of: "+", with: " ")
            let k = rawK.removingPercentEncoding ?? rawK
            let v = rawV.removingPercentEncoding ?? rawV
            if !k.isEmpty {
                map[k] = v
            }
        }
        return (path, map)
    }

    static func defaultReasonPhrase(_ code: Int) -> String {
        switch code {
        case 200: return "OK"
        case 206: return "Partial Content"
        case 301: return "Moved Permanently"
        case 302: return "Found"
        case 304: return "Not Modified"
        case 400: return "Bad Request"
        case 403: return "Forbidden"
        case 404: return "Not Found"
        case 416: return "Range Not Satisfiable"
        case 502: return "Bad Gateway"
        default: return "Status"
        }
    }

    fileprivate static func isHlsPlaylist(response: HTTPURLResponse, ruleUrl: String) -> Bool {
        if let ct = response.value(forHTTPHeaderField: "Content-Type")?.lowercased() {
            if ct.contains("mpegurl") || ct.contains("x-mpegurl") {
                return true
            }
        }
        let path = (response.url?.path ?? URL(string: ruleUrl)?.path ?? "").lowercased()
        return path.hasSuffix(".m3u8") || path.hasSuffix(".m3u")
    }
}

// MARK: - Streaming Relay & URLSession Delegate

private final class StreamRelay {
    private weak var proxy: LocalStreamProxy?
    private let method: String
    private let rule: StreamRule
    private let clientHeaders: [String: String]
    private let connection: NWConnection
    private weak var task: URLSessionDataTask?

    private let lock = NSLock()
    private var headersSent = false
    private var closed = false
    private var isBufferingHls = false
    private var hlsStatusCode: Int = 200
    private var hlsContentType: String = "application/vnd.apple.mpegurl; charset=utf-8"
    private var hlsFinalUrl: URL?
    private var hlsBuffer = Data()

    init(
        proxy: LocalStreamProxy,
        method: String,
        rule: StreamRule,
        clientHeaders: [String: String],
        connection: NWConnection,
        task: URLSessionDataTask
    ) {
        self.proxy = proxy
        self.method = method
        self.rule = rule
        self.clientHeaders = clientHeaders
        self.connection = connection
        self.task = task
    }

    func cancelFromClient() {
        lock.lock()
        let wasClosed = closed
        closed = true
        lock.unlock()
        if !wasClosed {
            task?.cancel()
        }
    }

    func didReceiveResponse(_ response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock()
        if closed {
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        lock.unlock()

        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            finishWithError("Invalid upstream HTTP response")
            return
        }

        // Rewrite HLS playlists when GET returns 200 so segments inherit custom headers & CORS
        let shouldRewriteHls = method == "GET"
            && http.statusCode == 200
            && LocalStreamProxy.isHlsPlaylist(response: http, ruleUrl: rule.url)
            && (!rule.headers.isEmpty || (http.url?.scheme?.lowercased() == "http"))

        if shouldRewriteHls {
            lock.lock()
            isBufferingHls = true
            hlsStatusCode = http.statusCode
            hlsContentType = http.value(forHTTPHeaderField: "Content-Type") ?? "application/vnd.apple.mpegurl; charset=utf-8"
            hlsFinalUrl = http.url ?? URL(string: rule.url)
            lock.unlock()
            completionHandler(.allow)
            return
        }

        let headerData = buildResponseHeaderData(http: http)
        lock.lock()
        headersSent = true
        lock.unlock()

        connection.send(content: headerData, completion: .contentProcessed { [weak self] error in
            guard let self else { return }
            if error != nil {
                self.cancelFromClient()
            } else if self.method == "HEAD" {
                self.finishCleanly()
            }
        })

        completionHandler(method == "HEAD" ? .cancel : .allow)
    }

    func didReceiveData(_ data: Data) {
        lock.lock()
        if closed {
            lock.unlock()
            return
        }
        if isBufferingHls {
            if hlsBuffer.count + data.count <= 4 * 1024 * 1024 {
                hlsBuffer.append(data)
            }
            lock.unlock()
            return
        }
        lock.unlock()

        connection.send(content: data, completion: .contentProcessed { [weak self] error in
            if error != nil {
                self?.cancelFromClient()
            }
        })
    }

    func didComplete(error: Error?) {
        lock.lock()
        let wasClosed = closed
        let bufferingHls = isBufferingHls
        let sentHeaders = headersSent
        let buffered = hlsBuffer
        let statusCode = hlsStatusCode
        let contentType = hlsContentType
        let finalUrl = hlsFinalUrl
        lock.unlock()

        if wasClosed {
            connection.cancel()
            return
        }

        if let error = error as NSError?, error.code != NSURLErrorCancelled {
            if !sentHeaders {
                let isDnsError = error.code == NSURLErrorCannotFindHost
                    || error.code == NSURLErrorDNSLookupFailed
                    || error.code == NSURLErrorCannotConnectToHost
                if isDnsError, let proxy {
                    proxy.attemptDohFallback(
                        method: method,
                        rule: rule,
                        clientHeaders: clientHeaders,
                        connection: connection
                    ) { [weak self] in
                        self?.finishWithError("Upstream error: \(error.localizedDescription)")
                    }
                    return
                }
                finishWithError("Upstream error: \(error.localizedDescription)")
            } else {
                finishCleanly()
            }
            return
        }

        if bufferingHls, let proxy, let baseUrl = finalUrl {
            let rawText = String(data: buffered, encoding: .utf8)
                ?? String(data: buffered, encoding: .isoLatin1)
                ?? ""
            let rewritten = proxy.rewriteHlsPlaylistIfNeeded(
                rawText,
                baseUrl: baseUrl,
                headers: rule.headers,
                requestHost: clientHeaders["host"]
            )
            proxy.sendSimpleResponse(
                connection: connection,
                code: statusCode,
                reason: LocalStreamProxy.defaultReasonPhrase(statusCode),
                body: rewritten,
                contentType: contentType
            )
            lock.lock()
            closed = true
            lock.unlock()
            return
        }

        finishCleanly()
    }

    private func buildResponseHeaderData(http: HTTPURLResponse) -> Data {
        let code = http.statusCode
        let reason = LocalStreamProxy.defaultReasonPhrase(code)
        var header = "HTTP/1.1 \(code) \(reason)\r\n"
        header += "Access-Control-Allow-Origin: *\r\n"
        header += "Access-Control-Expose-Headers: *\r\n"
        header += "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
        header += "Access-Control-Allow-Headers: *\r\n"
        header += "Connection: close\r\n"

        let passThrough = [
            "Content-Type",
            "Content-Length",
            "Content-Range",
            "Accept-Ranges",
            "ETag",
            "Last-Modified",
            "Cache-Control",
            "Content-Disposition",
        ]
        var hasAcceptRanges = false
        for name in passThrough {
            if let value = http.value(forHTTPHeaderField: name), !value.isEmpty {
                if name.caseInsensitiveCompare("Accept-Ranges") == .orderedSame {
                    hasAcceptRanges = true
                }
                header += "\(name): \(value)\r\n"
            }
        }
        if !hasAcceptRanges {
            header += "Accept-Ranges: bytes\r\n"
        }
        header += "\r\n"
        return Data(header.utf8)
    }

    private func finishWithError(_ message: String) {
        lock.lock()
        let alreadyClosed = closed
        closed = true
        lock.unlock()
        guard !alreadyClosed else { return }
        if let proxy {
            proxy.sendSimpleResponse(connection: connection, code: 502, reason: "Bad Gateway", body: message)
        } else {
            connection.cancel()
        }
    }

    private func finishCleanly() {
        lock.lock()
        let alreadyClosed = closed
        closed = true
        lock.unlock()
        guard !alreadyClosed else { return }
        connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
            self.connection.cancel()
        })
    }
}

private final class ProxySessionDelegate: NSObject, URLSessionDataDelegate {
    private let lock = NSLock()
    private var relays: [Int: StreamRelay] = [:]

    func register(relay: StreamRelay, for task: URLSessionTask) {
        lock.lock()
        relays[task.taskIdentifier] = relay
        lock.unlock()
    }

    private func relay(for task: URLSessionTask) -> StreamRelay? {
        lock.lock()
        defer { lock.unlock() }
        return relays[task.taskIdentifier]
    }

    private func removeRelay(for task: URLSessionTask) -> StreamRelay? {
        lock.lock()
        defer { lock.unlock() }
        return relays.removeValue(forKey: task.taskIdentifier)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let relay = relay(for: dataTask) else {
            completionHandler(.cancel)
            return
        }
        relay.didReceiveResponse(response, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        relay(for: dataTask)?.didReceiveData(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        removeRelay(for: task)?.didComplete(error: error)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // Preserve custom headers across redirects (e.g. quark/baidu CDN 302 redirects)
        var forwarded = request
        if let originalHeaders = task.originalRequest?.allHTTPHeaderFields {
            for (k, v) in originalHeaders {
                let lower = k.lowercased()
                if lower == "host" || lower == "content-length" { continue }
                if forwarded.value(forHTTPHeaderField: k) == nil {
                    forwarded.setValue(v, forHTTPHeaderField: k)
                }
            }
        }
        completionHandler(forwarded)
    }
}
