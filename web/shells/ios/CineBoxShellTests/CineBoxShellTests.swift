import Network
import XCTest
@testable import CineBox

final class CineBoxShellTests: XCTestCase {
    // MARK: - ServerConfigStore Tests

    func testNormalizeUrlHandlesSchemesAndLocalAddresses() {
        XCTAssertEqual(ServerConfigStore.normalizeUrl("cinebox.example.com/"), "https://cinebox.example.com")
        XCTAssertEqual(ServerConfigStore.normalizeUrl("192.168.1.10:3000/"), "http://192.168.1.10:3000")
        XCTAssertEqual(ServerConfigStore.normalizeUrl("100.64.0.12:8080"), "http://100.64.0.12:8080")
        XCTAssertEqual(ServerConfigStore.normalizeUrl("172.16.0.5:3000"), "http://172.16.0.5:3000")
        XCTAssertEqual(ServerConfigStore.normalizeUrl("localhost:3000"), "http://localhost:3000")
        XCTAssertEqual(ServerConfigStore.normalizeUrl("https://tv.demo.io///"), "https://tv.demo.io")
        XCTAssertEqual(ServerConfigStore.normalizeUrl("   "), "")
    }

    func testPreferredIpsParsingAndFormatting() {
        let input = """
        # comment
        tv.example.com=104.16.132.229
        media.example.com 172.67.10.20
        """
        let parsed = ServerConfigStore.parsePreferredIpsText(input)
        XCTAssertEqual(parsed["tv.example.com"], "104.16.132.229")
        XCTAssertEqual(parsed["media.example.com"], "172.67.10.20")

        let formatted = ServerConfigStore.formatPreferredIpsText(parsed)
        XCTAssertTrue(formatted.contains("tv.example.com=104.16.132.229"))
        XCTAssertTrue(formatted.contains("media.example.com=172.67.10.20"))
    }

    func testConfigStoreRoundTripPersistence() {
        let suiteName = "cinebox.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = ServerConfigStore(defaults: defaults, storageKey: "test_cfg")
        let ep = ServerEndpoint(id: "ep1", name: "主线", url: "cinebox.test.dev/", enabled: true)
        let cfg = ServerConfig(
            endpoints: [ep],
            activeEndpointId: "ep1",
            dohProvider: .dnspod,
            preferIpv4: false,
            preferredIps: ["cinebox.test.dev": "104.16.1.1"],
            playerEngine: .ksplayer
        )
        store.save(cfg)

        let loaded = store.load()
        XCTAssertEqual(loaded.endpoints.count, 1)
        XCTAssertEqual(loaded.endpoints.first?.url, "https://cinebox.test.dev")
        XCTAssertEqual(loaded.dohProvider, .dnspod)
        XCTAssertFalse(loaded.preferIpv4)
        XCTAssertEqual(loaded.preferredIps["cinebox.test.dev"], "104.16.1.1")
        XCTAssertEqual(loaded.playerEngine, .ksplayer)
    }

    // MARK: - ExternalSubtitleParser Tests

    func testParseSrtSubtitles() {
        let srt = """
        1
        00:00:01,500 --> 00:00:04,000
        你好，世界
        <i>第二行</i>

        2
        00:01:02,000 --> 00:01:05,500
        Second Cue
        """
        let cues = ExternalSubtitleParser.parse(text: srt)
        XCTAssertEqual(cues.count, 2)
        XCTAssertEqual(cues[0].startSec, 1.5, accuracy: 0.01)
        XCTAssertEqual(cues[0].endSec, 4.0, accuracy: 0.01)
        XCTAssertEqual(cues[0].text, "你好，世界\n第二行")
        XCTAssertEqual(ExternalSubtitleParser.activeText(in: cues, at: 2.0), "你好，世界\n第二行")
        XCTAssertNil(ExternalSubtitleParser.activeText(in: cues, at: 5.0))
        XCTAssertEqual(ExternalSubtitleParser.activeText(in: cues, at: 63.0), "Second Cue")
    }

    func testParseAssSubtitles() {
        let ass = """
        [Script Info]
        Title: Test
        [Events]
        Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
        Dialogue: 0,0:00:10.50,0:00:15.00,Default,,0,0,0,,{\\an8}第一行\\N第二行
        """
        let cues = ExternalSubtitleParser.parse(text: ass)
        XCTAssertEqual(cues.count, 1)
        XCTAssertEqual(cues[0].startSec, 10.5, accuracy: 0.01)
        XCTAssertEqual(cues[0].endSec, 15.0, accuracy: 0.01)
        XCTAssertEqual(cues[0].text, "第一行\n第二行")
    }

    // MARK: - LocalStreamProxy Tests

    func testLocalStreamProxyHealthOptionsAndRangeStreaming() async throws {
        let mockUpstream = try MockRangeHttpServer()
        defer { mockUpstream.stop() }

        let proxy = LocalStreamProxy()
        let port = proxy.start()
        defer { proxy.stop() }
        XCTAssertGreaterThan(port, 0)

        // 1. Health check
        let (healthData, healthResp) = try await URLSession.shared.data(from: URL(string: "\(proxy.getBaseUrl())/health")!)
        let healthHttp = try XCTUnwrap(healthResp as? HTTPURLResponse)
        XCTAssertEqual(healthHttp.statusCode, 200)
        XCTAssertEqual(healthHttp.value(forHTTPHeaderField: "Access-Control-Allow-Origin"), "*")
        let healthBody = String(data: healthData, encoding: .utf8) ?? ""
        XCTAssertTrue(healthBody.contains("\"ok\":true"))

        // 2. OPTIONS CORS preflight
        var optReq = URLRequest(url: URL(string: "\(proxy.getBaseUrl())/stream?id=abc")!)
        optReq.httpMethod = "OPTIONS"
        let (_, optResp) = try await URLSession.shared.data(for: optReq)
        let optHttp = try XCTUnwrap(optResp as? HTTPURLResponse)
        XCTAssertEqual(optHttp.statusCode, 204)
        XCTAssertEqual(optHttp.value(forHTTPHeaderField: "Access-Control-Allow-Origin"), "*")

        // 3. Register rule with custom headers & perform Range 206 request
        let proxiedUrlString = proxy.registerRule(
            url: "http://127.0.0.1:\(mockUpstream.port)/video.mp4",
            headers: [
                "Referer": "https://pan.quark.cn/",
                "User-Agent": "CineBoxTestUA/2.0",
                "Cookie": "sid=xyz123",
            ]
        )
        var rangeReq = URLRequest(url: URL(string: proxiedUrlString)!)
        rangeReq.setValue("bytes=4-11", forHTTPHeaderField: "Range")
        let (rangeData, rangeResp) = try await URLSession.shared.data(for: rangeReq)
        let rangeHttp = try XCTUnwrap(rangeResp as? HTTPURLResponse)

        XCTAssertEqual(rangeHttp.statusCode, 206)
        XCTAssertEqual(rangeHttp.value(forHTTPHeaderField: "Access-Control-Allow-Origin"), "*")
        XCTAssertEqual(rangeHttp.value(forHTTPHeaderField: "Content-Range"), "bytes 4-11/26")
        XCTAssertEqual(String(data: rangeData, encoding: .utf8), "EFGHIJKL")

        // Verify custom headers arrived at upstream
        XCTAssertEqual(mockUpstream.lastHeaders["referer"], "https://pan.quark.cn/")
        XCTAssertEqual(mockUpstream.lastHeaders["user-agent"], "CineBoxTestUA/2.0")
        XCTAssertEqual(mockUpstream.lastHeaders["cookie"], "sid=xyz123")
    }

    func testLocalStreamProxyPreferredIpDirectRoutingPreservesHostAndRange() async throws {
        let mockUpstream = try MockRangeHttpServer()
        defer { mockUpstream.stop() }

        let config = ServerConfig(
            endpoints: [],
            dohProvider: .alidns,
            preferIpv4: true,
            preferredIps: ["cdn.cinebox.invalid": "127.0.0.1"]
        )
        let proxy = LocalStreamProxy(
            configProvider: { config },
            networkResilience: NetworkResilience()
        )
        let port = proxy.start()
        defer { proxy.stop() }
        XCTAssertGreaterThan(port, 0)

        let proxiedUrl = proxy.registerRule(
            url: "http://cdn.cinebox.invalid:\(mockUpstream.port)/movie.mkv",
            headers: [
                "Referer": "https://drive.uc.cn/",
                "Cookie": "token=preferred-ip-ok",
            ]
        )

        var req = URLRequest(url: URL(string: proxiedUrl)!)
        req.setValue("bytes=0-5", forHTTPHeaderField: "Range")
        let (data, resp) = try await URLSession.shared.data(for: req)
        let http = try XCTUnwrap(resp as? HTTPURLResponse)

        XCTAssertEqual(http.statusCode, 206)
        XCTAssertEqual(http.value(forHTTPHeaderField: "Access-Control-Allow-Origin"), "*")
        XCTAssertEqual(String(data: data, encoding: .utf8), "ABCDEF")
        XCTAssertEqual(mockUpstream.lastHeaders["host"], "cdn.cinebox.invalid:\(mockUpstream.port)")
        XCTAssertEqual(mockUpstream.lastHeaders["referer"], "https://drive.uc.cn/")
        XCTAssertEqual(mockUpstream.lastHeaders["cookie"], "token=preferred-ip-ok")
    }

    func testShellMediaStatsFormatting() {
        let stats = ShellMediaStats(
            engine: .ksplayer,
            width: 3840,
            height: 2160,
            container: ShellMediaStats.normalizedContainerName("matroska,webm"),
            videoCodec: "HEVC",
            bitDepth: 10,
            dynamicRange: "HDR10",
            audioCodec: "TrueHD",
            fps: 23.976,
            displayFps: 24.0,
            downloadSpeedBps: 12.5 * 1024 * 1024,
            videoBitrateBps: 28_000_000,
            bufferAheadSec: 18.4,
            droppedFrames: 0,
            hardwareDecode: true
        )
        XCTAssertEqual(stats.resolutionLabel, "4K")
        XCTAssertEqual(stats.container, "MKV")
        XCTAssertTrue(stats.compactBadgeText.contains("4K"))
        XCTAssertTrue(stats.compactBadgeText.contains("MKV"))
        XCTAssertTrue(stats.compactBadgeText.contains("HEVC 10bit HDR10"))
        XCTAssertTrue(stats.compactBadgeText.contains("24fps"))
        XCTAssertTrue(stats.compactBadgeText.contains("12.5 MB/s"))
    }

    // MARK: - DLNA Cast Manager Tests

    func testDlnaDeviceDescriptionXmlParsing() {
        let xml = """
        <?xml version="1.0"?>
        <root xmlns="urn:schemas-upnp-org:device-1-0">
          <device>
            <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
            <friendlyName>客厅小米电视</friendlyName>
            <manufacturer>Xiaomi</manufacturer>
            <modelName>MiTV-AXSO0</modelName>
            <UDN>uuid:1234-5678-tv</UDN>
            <serviceList>
              <service>
                <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                <controlURL>/upnp/control/AVTransport1</controlURL>
              </service>
              <service>
                <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
                <controlURL>upnp/control/RenderingControl1</controlURL>
              </service>
            </serviceList>
          </device>
        </root>
        """
        let locUrl = URL(string: "http://192.168.1.88:49152/description.xml")!
        let parsed = DlnaCastManager.parseDeviceDescriptionXml(data: Data(xml.utf8), locationUrl: locUrl)
        XCTAssertNotNil(parsed)
        XCTAssertEqual(parsed?.id, "uuid:1234-5678-tv")
        XCTAssertEqual(parsed?.name, "客厅小米电视")
        XCTAssertEqual(parsed?.ip, "192.168.1.88")
        XCTAssertEqual(parsed?.manufacturer, "Xiaomi")
        XCTAssertEqual(parsed?.modelName, "MiTV-AXSO0")
        XCTAssertEqual(parsed?.controlUrl, "http://192.168.1.88:49152/upnp/control/AVTransport1")
        XCTAssertEqual(parsed?.renderingControlUrl, "http://192.168.1.88:49152/upnp/control/RenderingControl1")
    }

    func testDlnaTimeAndSoapHelpers() {
        XCTAssertEqual(DlnaCastManager.formatDlnaTime(0), "00:00:00")
        XCTAssertEqual(DlnaCastManager.formatDlnaTime(3661), "01:01:01")
        XCTAssertEqual(DlnaCastManager.parseDlnaTime("01:02:03"), 3723)
        XCTAssertEqual(DlnaCastManager.parseDlnaTime("00:15:30.500"), 930)
        XCTAssertEqual(DlnaCastManager.parseDlnaTime("NOT_IMPLEMENTED"), 0)

        let soap = """
        <s:Envelope><s:Body><u:GetPositionInfoResponse>
          <TrackDuration>01:18:00</TrackDuration>
          <RelTime>00:12:34</RelTime>
        </u:GetPositionInfoResponse></s:Body></s:Envelope>
        """
        XCTAssertEqual(DlnaCastManager.extractXmlTag("TrackDuration", in: soap), "01:18:00")
        XCTAssertEqual(DlnaCastManager.extractXmlTag("RelTime", in: soap), "00:12:34")
        XCTAssertEqual(LocalStreamProxy.extractStreamToken(path: "/stream/abcd1234.mp4", query: [:]), "abcd1234")
        XCTAssertEqual(LocalStreamProxy.extractStreamToken(path: "/stream", query: ["id": "xyz987"]), "xyz987")
    }

    func testEmbeddedPlayerBoundsParsing() {
        let parsed = EmbeddedPlayerBounds.parse(from: [
            "x": 12.5,
            "y": 54.0,
            "width": 390,
            "height": 220,
            "visible": true,
            "isFixed": true,
            "rotationDeg": 90,
        ])
        XCTAssertEqual(parsed.x, 12.5)
        XCTAssertEqual(parsed.y, 54.0)
        XCTAssertEqual(parsed.width, 390)
        XCTAssertEqual(parsed.height, 220)
        XCTAssertTrue(parsed.visible)
        XCTAssertTrue(parsed.isFixed)
        XCTAssertEqual(parsed.rotationDeg, 90)

        let invalidRot = EmbeddedPlayerBounds.parse(from: [
            "width": -10,
            "height": -5,
            "rotationDeg": 45,
        ])
        XCTAssertEqual(invalidRot.width, 0)
        XCTAssertEqual(invalidRot.height, 0)
        XCTAssertFalse(invalidRot.visible)
        XCTAssertEqual(invalidRot.rotationDeg, 0)
    }

    @MainActor
    func testReaderUrlDetectionDisablesSwipeBackOnlyInReader() {
        XCTAssertTrue(WebShellViewController.isReaderUrl(URL(string: "https://tv.flyo.fun/reading/read/book123/0")))
        XCTAssertTrue(WebShellViewController.isReaderUrl(URL(string: "https://tv.flyo.fun/reading/read/book123/12?offline=1")))
        XCTAssertTrue(WebShellViewController.isReaderUrl(URL(string: "https://tv.flyo.fun/preview/reading/read/book123/3")))
        XCTAssertFalse(WebShellViewController.isReaderUrl(URL(string: "https://tv.flyo.fun/reading")))
        XCTAssertFalse(WebShellViewController.isReaderUrl(URL(string: "https://tv.flyo.fun/reading/book/book123")))
        XCTAssertFalse(WebShellViewController.isReaderUrl(URL(string: "https://tv.flyo.fun/music")))
        XCTAssertFalse(WebShellViewController.isReaderUrl(nil))
    }

    func testOfflineMediaStoreDownloadRangeServeAndCleanup() async throws {
        let mockUpstream = try MockRangeHttpServer()
        defer { mockUpstream.stop() }

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("cinebox-offline-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let proxy = LocalStreamProxy()
        let port = proxy.start()
        defer { proxy.stop() }
        XCTAssertGreaterThan(port, 0)

        let store = OfflineMediaStore(
            rootDir: tempRoot,
            proxyBaseProvider: { proxy.getBaseUrl() }
        )
        proxy.setOfflineStore(store)

        let res = await store.download(
            id: "mo_test_song1",
            kind: "music",
            urlString: "http://127.0.0.1:\(mockUpstream.port)/demo.flac",
            headers: ["Referer": "https://www.bilibili.com/"],
            fileName: "demo.flac",
            mimeType: "audio/flac",
            meta: ["title": "Demo"]
        )
        XCTAssertEqual(res["ok"] as? Bool, true)
        let localUrlStr = try XCTUnwrap(res["localUrl"] as? String)
        XCTAssertTrue(localUrlStr.contains("/local/mo_test_song1.flac"))
        XCTAssertEqual(res["bytes"] as? Int64, Int64(mockUpstream.payload.count))
        XCTAssertEqual(mockUpstream.lastHeaders["referer"], "https://www.bilibili.com/")

        // Verify local Range 206 + CORS streaming via LocalStreamProxy
        var rangeReq = URLRequest(url: URL(string: localUrlStr)!)
        rangeReq.setValue("bytes=4-9", forHTTPHeaderField: "Range")
        let (slice, resp) = try await URLSession.shared.data(for: rangeReq)
        let http = try XCTUnwrap(resp as? HTTPURLResponse)
        XCTAssertEqual(http.statusCode, 206)
        XCTAssertEqual(http.value(forHTTPHeaderField: "Access-Control-Allow-Origin"), "*")
        XCTAssertEqual(http.value(forHTTPHeaderField: "Content-Range"), "bytes 4-9/26")
        XCTAssertEqual(String(data: slice, encoding: .utf8), "EFGHIJ")

        // Verify usage & removal
        let usage = store.getUsage()
        XCTAssertEqual(usage["totalBytes"] as? Int64, 26)
        XCTAssertTrue(store.remove(id: "mo_test_song1"))
        XCTAssertNil(store.get(id: "mo_test_song1"))
    }
}

/// Tiny loopback HTTP server for verifying Range/206 and custom header injection in unit tests.
private final class MockRangeHttpServer {
    let payload = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ".utf8)
    private(set) var port: UInt16 = 0
    private let listener: NWListener
    private let queue = DispatchQueue(label: "com.cinebox.shell.tests.mockupstream")
    private let lock = NSLock()
    private var _lastHeaders: [String: String] = [:]

    var lastHeaders: [String: String] {
        lock.lock()
        defer { lock.unlock() }
        return _lastHeaders
    }

    init() throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: params)
        self.listener = listener

        let sem = DispatchSemaphore(value: 0)
        var assignedPort: UInt16 = 0
        listener.stateUpdateHandler = { state in
            if case .ready = state {
                assignedPort = listener.port?.rawValue ?? 0
                sem.signal()
            } else if case .failed = state {
                sem.signal()
            }
        }
        listener.newConnectionHandler = { [weak self] conn in
            self?.serve(conn)
        }
        listener.start(queue: queue)
        _ = sem.wait(timeout: .now() + 3.0)
        guard assignedPort > 0 else {
            throw NSError(domain: "MockRangeHttpServer", code: 1)
        }
        self.port = assignedPort
    }

    func stop() {
        listener.cancel()
    }

    private func serve(_ conn: NWConnection) {
        conn.start(queue: queue)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, _, _ in
            guard let self, let data, let text = String(data: data, encoding: .isoLatin1) else {
                conn.cancel()
                return
            }
            var headers: [String: String] = [:]
            for line in text.components(separatedBy: "\r\n").dropFirst() {
                if line.isEmpty { break }
                if let c = line.firstIndex(of: ":") {
                    let k = String(line[..<c]).trimmingCharacters(in: .whitespaces).lowercased()
                    let v = String(line[line.index(after: c)...]).trimmingCharacters(in: .whitespaces)
                    headers[k] = v
                }
            }
            self.lock.lock()
            self._lastHeaders = headers
            self.lock.unlock()

            let responseData: Data
            if let range = headers["range"], range.hasPrefix("bytes=") {
                let spec = range.dropFirst("bytes=".count)
                let bounds = spec.split(separator: "-")
                let start = Int(bounds[0]) ?? 0
                let end = bounds.count > 1 ? (Int(bounds[1]) ?? (self.payload.count - 1)) : (self.payload.count - 1)
                let slice = Data(self.payload[start...end])
                let head =
                    "HTTP/1.1 206 Partial Content\r\n" +
                    "Content-Type: video/mp4\r\n" +
                    "Accept-Ranges: bytes\r\n" +
                    "Content-Range: bytes \(start)-\(end)/\(self.payload.count)\r\n" +
                    "Content-Length: \(slice.count)\r\n" +
                    "Connection: close\r\n\r\n"
                var buf = Data(head.utf8)
                buf.append(slice)
                responseData = buf
            } else {
                let body = Data(self.payload)
                let head =
                    "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: video/mp4\r\n" +
                    "Accept-Ranges: bytes\r\n" +
                    "Content-Length: \(body.count)\r\n" +
                    "Connection: close\r\n\r\n"
                var buf = Data(head.utf8)
                buf.append(body)
                responseData = buf
            }

            conn.send(content: responseData, completion: .contentProcessed { _ in
                conn.cancel()
            })
        }
    }
}
