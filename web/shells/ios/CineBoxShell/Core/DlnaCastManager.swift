import Foundation
import Darwin

struct DlnaDeviceInfo: Equatable {
    let id: String
    let name: String
    let ip: String
    let manufacturer: String?
    let modelName: String?
    let controlUrl: String
    let renderingControlUrl: String?
    let serviceType: String

    func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "id": id,
            "name": name,
            "ip": ip,
            "controlUrl": controlUrl,
            "serviceType": serviceType,
        ]
        if let manufacturer, !manufacturer.isEmpty {
            dict["manufacturer"] = manufacturer
        }
        if let modelName, !modelName.isEmpty {
            dict["modelName"] = modelName
        }
        if let renderingControlUrl, !renderingControlUrl.isEmpty {
            dict["renderingControlUrl"] = renderingControlUrl
        }
        return dict
    }
}

struct DlnaPlaybackSnapshot: Equatable {
    let connected: Bool
    let deviceId: String
    let deviceName: String
    let transportState: String
    let positionSec: Int
    let durationSec: Int
    let volume: Int?
    let proxyMode: String

    func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "connected": connected,
            "deviceId": deviceId,
            "deviceName": deviceName,
            "transportState": transportState,
            "positionSec": positionSec,
            "durationSec": durationSec,
            "proxyMode": proxyMode,
        ]
        if let volume {
            dict["volume"] = volume
        }
        return dict
    }
}

/// Pure-Swift DLNA (SSDP M-SEARCH + UPnP AVTransport/RenderingControl SOAP 1.1) casting manager.
/// Reuses `LocalStreamProxy`'s on-demand LAN relay when streams require custom headers (Quark/Baidu/etc.).
final class DlnaCastManager {
    static let avTransportServiceType = "urn:schemas-upnp-org:service:AVTransport:1"
    static let renderingControlServiceType = "urn:schemas-upnp-org:service:RenderingControl:1"

    private let localStreamProxy: LocalStreamProxy
    private let session: URLSession
    private let lock = NSLock()
    private var devicesById: [String: DlnaDeviceInfo] = [:]
    private var activeDeviceId: String?
    private var activeProxyMode: String = "direct"

    init(localStreamProxy: LocalStreamProxy) {
        self.localStreamProxy = localStreamProxy
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 5
        cfg.timeoutIntervalForResource = 8
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        cfg.urlCache = nil
        self.session = URLSession(configuration: cfg)
    }

    deinit {
        session.invalidateAndCancel()
    }

    func getDevice(id: String) -> DlnaDeviceInfo? {
        lock.lock()
        defer { lock.unlock() }
        return devicesById[id]
    }

    func discover(timeoutMs: Int = 3000) async -> [DlnaDeviceInfo] {
        let clampedMs = max(1200, min(6000, timeoutMs))
        let locations = await Task.detached(priority: .userInitiated) {
            Self.runSsdpDiscovery(timeoutMs: clampedMs)
        }.value

        if locations.isEmpty {
            lock.lock()
            let existing = Array(devicesById.values).sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            lock.unlock()
            return existing
        }

        var found: [DlnaDeviceInfo] = []
        await withTaskGroup(of: DlnaDeviceInfo?.self) { group in
            for loc in locations {
                group.addTask { [weak self] in
                    await self?.fetchDeviceDescription(location: loc)
                }
            }
            for await item in group {
                if let device = item {
                    found.append(device)
                }
            }
        }

        var deduped: [String: DlnaDeviceInfo] = [:]
        for dev in found {
            deduped[dev.id] = dev
        }
        let sorted = deduped.values.sorted {
            $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
        }

        lock.lock()
        for dev in sorted {
            devicesById[dev.id] = dev
        }
        lock.unlock()

        return sorted
    }

    func cast(
        deviceId: String,
        url: String,
        headers: [String: String],
        title: String,
        positionSec: Double,
        forceProxy: Bool
    ) async -> (ok: Bool, proxyMode: String, castUrl: String?, error: String?) {
        guard let device = getDevice(id: deviceId) else {
            return (false, "direct", nil, "未找到目标投屏设备，请重新扫描电视")
        }

        var upstreamUrl = url.trimmingCharacters(in: .whitespacesAndNewlines)
        var effectiveHeaders = headers

        // If Web passed a 127.0.0.1 local proxy URL, recover the original upstream rule so the TV can pull via LAN
        if let unwrapped = localStreamProxy.unwrapLocalRule(from: upstreamUrl) {
            upstreamUrl = unwrapped.url
            if effectiveHeaders.isEmpty {
                effectiveHeaders = unwrapped.headers
            }
        }

        guard !upstreamUrl.isEmpty else {
            return (false, "direct", nil, "无效的播放地址")
        }

        let isLoopback = Self.isLoopbackUrl(upstreamUrl)
        let needsLanProxy = forceProxy || !effectiveHeaders.isEmpty || isLoopback
        let castUrl: String
        let proxyMode: String

        if needsLanProxy {
            guard let lanUrl = localStreamProxy.registerLanRule(url: upstreamUrl, headers: effectiveHeaders) else {
                return (false, "lan_proxy", nil, "未能获取手机局域网 Wi-Fi IP，请确认手机与电视连接在同一 Wi-Fi")
            }
            castUrl = lanUrl
            proxyMode = "lan_proxy"
        } else {
            castUrl = upstreamUrl
            proxyMode = "direct"
        }

        // Best-effort Stop previous session before loading new URI
        _ = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "Stop",
            bodyXml: "<InstanceID>0</InstanceID>"
        )

        let metadataXml = Self.buildDidlLiteMetadata(url: castUrl, title: title.isEmpty ? "CineBox 视频" : title)
        let setUriBody = """
        <InstanceID>0</InstanceID>
        <CurrentURI>\(Self.xmlEscape(castUrl))</CurrentURI>
        <CurrentURIMetaData>\(Self.xmlEscape(metadataXml))</CurrentURIMetaData>
        """

        let setResult = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "SetAVTransportURI",
            bodyXml: setUriBody
        )
        guard setResult.ok else {
            return (false, proxyMode, castUrl, setResult.error ?? "电视拒绝加载该视频地址（SetAVTransportURI 失败）")
        }

        let playBody = """
        <InstanceID>0</InstanceID>
        <Speed>1</Speed>
        """
        let playResult = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "Play",
            bodyXml: playBody
        )
        guard playResult.ok else {
            return (false, proxyMode, castUrl, playResult.error ?? "电视启动播放失败（Play 失败）")
        }

        lock.lock()
        activeDeviceId = device.id
        activeProxyMode = proxyMode
        lock.unlock()

        // Optional initial seek if resuming progress > 5s
        let targetSec = Int(positionSec.rounded(.down))
        if targetSec > 5 {
            try? await Task.sleep(nanoseconds: 800_000_000)
            _ = await seek(deviceId: device.id, positionSec: targetSec)
        }

        return (true, proxyMode, castUrl, nil)
    }

    func play(deviceId: String) async -> Bool {
        guard let device = getDevice(id: deviceId) else { return false }
        let res = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "Play",
            bodyXml: "<InstanceID>0</InstanceID><Speed>1</Speed>"
        )
        return res.ok
    }

    func pause(deviceId: String) async -> Bool {
        guard let device = getDevice(id: deviceId) else { return false }
        let res = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "Pause",
            bodyXml: "<InstanceID>0</InstanceID>"
        )
        return res.ok
    }

    func stop(deviceId: String) async -> Bool {
        guard let device = getDevice(id: deviceId) else {
            localStreamProxy.stopLanRelay()
            return false
        }
        let res = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "Stop",
            bodyXml: "<InstanceID>0</InstanceID>"
        )
        lock.lock()
        if activeDeviceId == deviceId {
            activeDeviceId = nil
        }
        lock.unlock()
        localStreamProxy.stopLanRelay()
        return res.ok
    }

    func seek(deviceId: String, positionSec: Int) async -> Bool {
        guard let device = getDevice(id: deviceId) else { return false }
        let target = Self.formatDlnaTime(max(0, positionSec))
        let body = """
        <InstanceID>0</InstanceID>
        <Unit>REL_TIME</Unit>
        <Target>\(target)</Target>
        """
        let res = await sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "Seek",
            bodyXml: body
        )
        return res.ok
    }

    func setVolume(deviceId: String, volume: Int) async -> Bool {
        guard let device = getDevice(id: deviceId),
              let rcUrl = device.renderingControlUrl, !rcUrl.isEmpty else {
            return false
        }
        let clamped = max(0, min(100, volume))
        let body = """
        <InstanceID>0</InstanceID>
        <Channel>Master</Channel>
        <DesiredVolume>\(clamped)</DesiredVolume>
        """
        let res = await sendSoapAction(
            controlUrl: rcUrl,
            serviceType: Self.renderingControlServiceType,
            action: "SetVolume",
            bodyXml: body
        )
        return res.ok
    }

    func getState(deviceId: String) async -> DlnaPlaybackSnapshot? {
        guard let device = getDevice(id: deviceId) else { return nil }

        async let transportTask = sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "GetTransportInfo",
            bodyXml: "<InstanceID>0</InstanceID>"
        )
        async let positionTask = sendSoapAction(
            controlUrl: device.controlUrl,
            serviceType: device.serviceType,
            action: "GetPositionInfo",
            bodyXml: "<InstanceID>0</InstanceID>"
        )
        async let volumeTask: (ok: Bool, responseBody: String, error: String?) = {
            if let rcUrl = device.renderingControlUrl, !rcUrl.isEmpty {
                return await self.sendSoapAction(
                    controlUrl: rcUrl,
                    serviceType: Self.renderingControlServiceType,
                    action: "GetVolume",
                    bodyXml: "<InstanceID>0</InstanceID><Channel>Master</Channel>"
                )
            }
            return (false, "", nil)
        }()

        let (transportRes, positionRes, volumeRes) = await (transportTask, positionTask, volumeTask)
        guard transportRes.ok || positionRes.ok else { return nil }

        let transportState = Self.extractXmlTag("CurrentTransportState", in: transportRes.responseBody) ?? "UNKNOWN"
        let relTimeStr = Self.extractXmlTag("RelTime", in: positionRes.responseBody) ?? ""
        let durStr = Self.extractXmlTag("TrackDuration", in: positionRes.responseBody) ?? ""
        let volStr = volumeRes.ok ? Self.extractXmlTag("CurrentVolume", in: volumeRes.responseBody) : nil

        lock.lock()
        let proxyMode = activeProxyMode
        lock.unlock()

        return DlnaPlaybackSnapshot(
            connected: true,
            deviceId: device.id,
            deviceName: device.name,
            transportState: transportState.uppercased(),
            positionSec: Self.parseDlnaTime(relTimeStr),
            durationSec: Self.parseDlnaTime(durStr),
            volume: volStr.flatMap { Int($0.trimmingCharacters(in: .whitespacesAndNewlines)) },
            proxyMode: proxyMode
        )
    }

    // MARK: - SSDP M-SEARCH Discovery

    private static func runSsdpDiscovery(timeoutMs: Int) -> [String] {
        let fd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else { return [] }
        defer { Darwin.close(fd) }

        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var ttl: UInt8 = 4
        setsockopt(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, socklen_t(MemoryLayout<UInt8>.size))

        var rcvTimeout = timeval(tv_sec: 0, tv_usec: 250_000)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &rcvTimeout, socklen_t(MemoryLayout<timeval>.size))

        // Bind to ephemeral local port on all interfaces (or Wi-Fi IPv4 when available)
        var localAddr = sockaddr_in()
        localAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        localAddr.sin_family = sa_family_t(AF_INET)
        localAddr.sin_port = 0
        if let wifiIp = LocalStreamProxy.localWiFiIPv4Address() {
            inet_pton(AF_INET, wifiIp, &localAddr.sin_addr)
            var mcastIf = localAddr.sin_addr
            setsockopt(fd, IPPROTO_IP, IP_MULTICAST_IF, &mcastIf, socklen_t(MemoryLayout<in_addr>.size))
        } else {
            localAddr.sin_addr.s_addr = INADDR_ANY.bigEndian
        }

        let bindOk = withUnsafePointer(to: &localAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                Darwin.bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        if bindOk != 0 {
            // Fallback bind INADDR_ANY
            localAddr.sin_addr.s_addr = INADDR_ANY.bigEndian
            _ = withUnsafePointer(to: &localAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    Darwin.bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }

        var multicastAddr = sockaddr_in()
        multicastAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        multicastAddr.sin_family = sa_family_t(AF_INET)
        multicastAddr.sin_port = UInt16(1900).bigEndian
        inet_pton(AF_INET, "239.255.255.250", &multicastAddr.sin_addr)

        let targets = [
            "urn:schemas-upnp-org:service:AVTransport:1",
            "urn:schemas-upnp-org:device:MediaRenderer:1",
        ]

        func sendProbes() {
            for st in targets {
                let packet =
                    "M-SEARCH * HTTP/1.1\r\n" +
                    "HOST: 239.255.255.250:1900\r\n" +
                    "MAN: \"ssdp:discover\"\r\n" +
                    "MX: 2\r\n" +
                    "ST: \(st)\r\n" +
                    "USER-AGENT: CineBox/1.0 UPnP/1.1\r\n\r\n"
                let bytes = Array(packet.utf8)
                _ = bytes.withUnsafeBytes { rawBuf in
                    withUnsafePointer(to: &multicastAddr) { ptr in
                        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                            Darwin.sendto(
                                fd,
                                rawBuf.baseAddress,
                                bytes.count,
                                0,
                                sa,
                                socklen_t(MemoryLayout<sockaddr_in>.size)
                            )
                        }
                    }
                }
            }
        }

        sendProbes()

        var locations = Set<String>()
        var recvBuf = [UInt8](repeating: 0, count: 4096)
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000.0)
        var sentSecondRound = false
        let secondRoundAt = Date().addingTimeInterval(0.35)

        while Date() < deadline {
            if !sentSecondRound && Date() >= secondRoundAt {
                sentSecondRound = true
                sendProbes()
            }
            var senderAddr = sockaddr_in()
            var senderLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n = withUnsafeMutablePointer(to: &senderAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    Darwin.recvfrom(fd, &recvBuf, recvBuf.count, 0, sa, &senderLen)
                }
            }
            if n > 0, let text = String(bytes: recvBuf[0..<n], encoding: .utf8) ?? String(bytes: recvBuf[0..<n], encoding: .isoLatin1) {
                if let loc = parseSsdpLocation(from: text) {
                    locations.insert(loc)
                }
            }
        }

        return Array(locations)
    }

    static func parseSsdpLocation(from response: String) -> String? {
        for line in response.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.lowercased().hasPrefix("location:") {
                let value = trimmed.dropFirst("location:".count).trimmingCharacters(in: .whitespacesAndNewlines)
                if value.lowercased().hasPrefix("http://") || value.lowercased().hasPrefix("https://") {
                    return value
                }
            }
        }
        return nil
    }

    // MARK: - Device Description XML

    private func fetchDeviceDescription(location: String) async -> DlnaDeviceInfo? {
        guard let url = URL(string: location) else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 3.5)
        req.httpMethod = "GET"
        do {
            let (data, resp) = try await session.data(for: req)
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                return nil
            }
            return Self.parseDeviceDescriptionXml(data: data, locationUrl: url)
        } catch {
            return nil
        }
    }

    static func parseDeviceDescriptionXml(data: Data, locationUrl: URL) -> DlnaDeviceInfo? {
        let parser = UpnpDeviceXmlParser(locationUrl: locationUrl)
        return parser.parse(data: data)
    }

    // MARK: - SOAP 1.1 Control

    private func sendSoapAction(
        controlUrl: String,
        serviceType: String,
        action: String,
        bodyXml: String
    ) async -> (ok: Bool, responseBody: String, error: String?) {
        guard let url = URL(string: controlUrl) else {
            return (false, "", "无效的设备控制地址")
        }

        let envelope = """
        <?xml version="1.0" encoding="utf-8"?>
        <s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
        <s:Body>
        <u:\(action) xmlns:u="\(serviceType)">
        \(bodyXml)
        </u:\(action)>
        </s:Body>
        </s:Envelope>
        """

        var req = URLRequest(url: url, timeoutInterval: 5.0)
        req.httpMethod = "POST"
        req.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
        req.setValue("\"\(serviceType)#\(action)\"", forHTTPHeaderField: "SOAPACTION")
        req.httpBody = Data(envelope.utf8)

        do {
            let (data, resp) = try await session.data(for: req)
            let text = String(data: data, encoding: .utf8) ?? ""
            guard let http = resp as? HTTPURLResponse else {
                return (false, text, "设备响应无效")
            }
            if (200..<300).contains(http.statusCode) {
                return (true, text, nil)
            }
            let fault = Self.extractXmlTag("errorDescription", in: text) ?? Self.extractXmlTag("faultstring", in: text)
            return (false, text, fault.map { "电视返回错误 (HTTP \(http.statusCode)): \($0)" } ?? "电视返回 HTTP \(http.statusCode)")
        } catch {
            return (false, "", "连接电视失败：\(error.localizedDescription)")
        }
    }

    // MARK: - Helpers

    static func buildDidlLiteMetadata(url: String, title: String) -> String {
        let mime = inferMimeType(for: url)
        let protocolInfo = "http-get:*:\(mime):DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000"
        return """
        <DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">
        <item id="0" parentID="-1" restricted="1">
        <dc:title>\(xmlEscape(title))</dc:title>
        <upnp:class>object.item.videoItem.movie</upnp:class>
        <res protocolInfo="\(protocolInfo)">\(xmlEscape(url))</res>
        </item>
        </DIDL-Lite>
        """
    }

    static func inferMimeType(for url: String) -> String {
        let lower = (URL(string: url)?.path ?? url).lowercased()
        if lower.contains(".m3u8") || lower.contains("m3u8") { return "application/vnd.apple.mpegurl" }
        if lower.hasSuffix(".mkv") { return "video/x-matroska" }
        if lower.hasSuffix(".ts") { return "video/MP2T" }
        if lower.hasSuffix(".flv") { return "video/x-flv" }
        if lower.hasSuffix(".webm") { return "video/webm" }
        return "video/mp4"
    }

    static func isLoopbackUrl(_ urlString: String) -> Bool {
        guard let host = URL(string: urlString)?.host?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }

    static func xmlEscape(_ text: String) -> String {
        text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&apos;")
    }

    static func formatDlnaTime(_ totalSeconds: Int) -> String {
        let safe = max(0, totalSeconds)
        let h = safe / 3600
        let m = (safe % 3600) / 60
        let s = safe % 60
        return String(format: "%02d:%02d:%02d", h, m, s)
    }

    static func parseDlnaTime(_ raw: String) -> Int {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed.uppercased() == "NOT_IMPLEMENTED" {
            return 0
        }
        let noFraction = trimmed.split(separator: ".").first.map(String.init) ?? trimmed
        let parts = noFraction.split(separator: ":").compactMap { Int($0) }
        if parts.count == 3 {
            return max(0, parts[0] * 3600 + parts[1] * 60 + parts[2])
        }
        if parts.count == 2 {
            return max(0, parts[0] * 60 + parts[1])
        }
        return 0
    }

    static func extractXmlTag(_ tagName: String, in xml: String) -> String? {
        let pattern = "<(?:[a-zA-Z0-9_-]+:)?\(NSRegularExpression.escapedPattern(for: tagName))(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?\(NSRegularExpression.escapedPattern(for: tagName))>"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return nil
        }
        let ns = xml as NSString
        guard let match = regex.firstMatch(in: xml, range: NSRange(location: 0, length: ns.length)),
              match.numberOfRanges >= 2 else {
            return nil
        }
        return ns.substring(with: match.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// MARK: - UPnP Device Description XML Parser

private final class UpnpDeviceXmlParser: NSObject, XMLParserDelegate {
    private let locationUrl: URL

    private var currentElement = ""
    private var currentText = ""
    private var inService = false
    private var currentServiceType = ""
    private var currentControlUrl = ""

    private var urlBase: String?
    private var friendlyName: String?
    private var manufacturer: String?
    private var modelName: String?
    private var udn: String?
    private var avTransportControlUrl: String?
    private var avTransportServiceType: String?
    private var renderingControlUrl: String?

    init(locationUrl: URL) {
        self.locationUrl = locationUrl
    }

    func parse(data: Data) -> DlnaDeviceInfo? {
        let xmlParser = XMLParser(data: data)
        xmlParser.delegate = self
        xmlParser.parse()

        guard let rawControl = avTransportControlUrl,
              let resolvedControl = resolveUrl(rawControl) else {
            return nil
        }

        let ip = locationUrl.host ?? ""
        let resolvedRc = renderingControlUrl.flatMap { resolveUrl($0) }
        let cleanName = (friendlyName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? (modelName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? "DLNA 电视 (\(ip))"
        let cleanId = (udn?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? resolvedControl

        return DlnaDeviceInfo(
            id: cleanId,
            name: cleanName,
            ip: ip,
            manufacturer: manufacturer?.trimmingCharacters(in: .whitespacesAndNewlines),
            modelName: modelName?.trimmingCharacters(in: .whitespacesAndNewlines),
            controlUrl: resolvedControl,
            renderingControlUrl: resolvedRc,
            serviceType: avTransportServiceType ?? DlnaCastManager.avTransportServiceType
        )
    }

    private func resolveUrl(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.lowercased().hasPrefix("http://") || trimmed.lowercased().hasPrefix("https://") {
            return trimmed
        }
        let base = urlBase.flatMap { URL(string: $0) } ?? locationUrl
        return URL(string: trimmed, relativeTo: base)?.absoluteURL.absoluteString
    }

    func parser(
        _ parser: XMLParser,
        didStartElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?,
        attributes attributeDict: [String: String] = [:]
    ) {
        let local = elementName.split(separator: ":").last.map(String.init)?.lowercased() ?? elementName.lowercased()
        currentElement = local
        currentText = ""
        if local == "service" {
            inService = true
            currentServiceType = ""
            currentControlUrl = ""
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        currentText += string
    }

    func parser(
        _ parser: XMLParser,
        didEndElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?
    ) {
        let local = elementName.split(separator: ":").last.map(String.init)?.lowercased() ?? elementName.lowercased()
        let val = currentText.trimmingCharacters(in: .whitespacesAndNewlines)

        if inService {
            if local == "servicetype" {
                currentServiceType = val
            } else if local == "controlurl" {
                currentControlUrl = val
            } else if local == "service" {
                let lowerType = currentServiceType.lowercased()
                if lowerType.contains("avtransport") && !currentControlUrl.isEmpty {
                    avTransportControlUrl = currentControlUrl
                    avTransportServiceType = currentServiceType
                } else if lowerType.contains("renderingcontrol") && !currentControlUrl.isEmpty {
                    renderingControlUrl = currentControlUrl
                }
                inService = false
            }
        } else {
            switch local {
            case "urlbase":
                if urlBase == nil && !val.isEmpty { urlBase = val }
            case "friendlyname":
                if friendlyName == nil && !val.isEmpty { friendlyName = val }
            case "manufacturer":
                if manufacturer == nil && !val.isEmpty { manufacturer = val }
            case "modelname":
                if modelName == nil && !val.isEmpty { modelName = val }
            case "udn":
                if udn == nil && !val.isEmpty { udn = val }
            default:
                break
            }
        }
        currentText = ""
    }
}
