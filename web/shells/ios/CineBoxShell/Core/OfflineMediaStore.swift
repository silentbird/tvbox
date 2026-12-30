import Foundation

struct OfflineMediaRecord: Codable, Equatable {
    let id: String
    let kind: String
    let fileName: String
    let mimeType: String
    let bytes: Int64
    let createdAt: Int64
    var accessedAt: Int64
    let metaJson: String?
}

struct OfflineFileInfo {
    let fileUrl: URL
    let mimeType: String
    let bytes: Int64
}

/// Native on-device offline media storage (iOS Sandbox `Application Support/CineBoxOffline`).
///
/// Features:
/// - Excluded from iCloud backup (`isExcludedFromBackup = true`)
/// - Direct upstream HTTP download with custom headers (0 VPS media traffic)
/// - Atomic `.part` -> final file commit + cancellation cleanup
/// - Per-kind LRU eviction (e.g. `music_cache` auto-evicts oldest accessed files above limit)
/// - Exposed via `LocalStreamProxy` `/local/<id>` with HTTP Range 206 + CORS for both `AVPlayer` and `WKWebView`
final class OfflineMediaStore {
    typealias EventHandler = ([String: Any]) -> Void

    private static let defaultUserAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1"

    private let rootDir: URL
    private let manifestUrl: URL
    private let proxyBaseProvider: () -> String
    private let onEvent: EventHandler

    private let stateLock = NSLock()
    private var records: [String: OfflineMediaRecord] = [:]
    private var kindLimits: [String: Int64] = [
        "music_cache": 300 * 1024 * 1024,
    ]
    private var activeTasks: [String: Task<Void, Never>] = [:]
    private let session: URLSession

    init(
        rootDir: URL? = nil,
        proxyBaseProvider: @escaping () -> String,
        onEvent: @escaping EventHandler = { _ in }
    ) {
        if let rootDir {
            self.rootDir = rootDir
        } else {
            let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.rootDir = base.appendingPathComponent("CineBoxOffline", isDirectory: true)
        }
        self.manifestUrl = self.rootDir.appendingPathComponent("manifest.json", isDirectory: false)
        self.proxyBaseProvider = proxyBaseProvider
        self.onEvent = onEvent

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 0
        cfg.httpMaximumConnectionsPerHost = 6
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        cfg.urlCache = nil
        self.session = URLSession(configuration: cfg)

        ensureRootDirectory()
        loadManifest()
    }

    deinit {
        session.invalidateAndCancel()
    }

    private func ensureRootDirectory() {
        let fm = FileManager.default
        if !fm.fileExists(atPath: rootDir.path) {
            try? fm.createDirectory(at: rootDir, withIntermediateDirectories: true)
        }
        var dirUrl = rootDir
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dirUrl.setResourceValues(values)
    }

    private func loadManifest() {
        guard let data = try? Data(contentsOf: manifestUrl),
              let decoded = try? JSONDecoder().decode([String: OfflineMediaRecord].self, from: data) else {
            return
        }
        let fm = FileManager.default
        var valid: [String: OfflineMediaRecord] = [:]
        for (id, rec) in decoded {
            let fileUrl = rootDir.appendingPathComponent(rec.fileName)
            if fm.fileExists(atPath: fileUrl.path) {
                valid[id] = rec
            }
        }
        stateLock.lock()
        records = valid
        stateLock.unlock()
        if valid.count != decoded.count {
            persistManifest()
        }
    }

    private func persistManifest() {
        stateLock.lock()
        let snapshot = records
        stateLock.unlock()
        ensureRootDirectory()
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        let tmpUrl = manifestUrl.appendingPathExtension("tmp")
        try? data.write(to: tmpUrl, options: .atomic)
        _ = try? FileManager.default.replaceItemAt(manifestUrl, withItemAt: tmpUrl)
    }

    private static func sanitizeId(_ raw: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")
        let filtered = raw.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
        let str = String(filtered)
        return String(str.prefix(128))
    }

    private static func inferExtension(urlString: String, fileName: String?, mimeType: String?) -> String {
        if let fileName, let dot = fileName.lastIndex(of: ".") {
            let ext = String(fileName[fileName.index(after: dot)...]).lowercased()
            if !ext.isEmpty && ext.count <= 6 && ext.allSatisfy({ $0.isLetter || $0.isNumber }) {
                return ext
            }
        }
        if let mimeType {
            let low = mimeType.lowercased()
            if low.contains("flac") { return "flac" }
            if low.contains("wav") { return "wav" }
            if low.contains("ogg") { return "ogg" }
            if low.contains("mp4") || low.contains("m4a") || low.contains("aac") { return "m4a" }
            if low.contains("mpeg") || low.contains("mp3") { return "mp3" }
            if low.contains("matroska") { return "mkv" }
        }
        let path = (URL(string: urlString)?.path ?? "").lowercased()
        if let dot = path.lastIndex(of: ".") {
            let ext = String(path[path.index(after: dot)...])
            if !ext.isEmpty && ext.count <= 6 && ext.allSatisfy({ $0.isLetter || $0.isNumber }) {
                return ext
            }
        }
        return "bin"
    }

    static func inferMimeType(for ext: String, fallback: String? = nil) -> String {
        if let fallback, !fallback.isEmpty, fallback != "application/octet-stream" {
            return fallback
        }
        switch ext.lowercased() {
        case "flac": return "audio/flac"
        case "mp3": return "audio/mpeg"
        case "m4a", "aac": return "audio/mp4"
        case "ogg": return "audio/ogg"
        case "wav": return "audio/wav"
        case "mp4": return "video/mp4"
        case "mkv": return "video/x-matroska"
        case "ts": return "video/mp2t"
        case "m3u8": return "application/vnd.apple.mpegurl"
        default: return "application/octet-stream"
        }
    }

    func localUrl(for record: OfflineMediaRecord) -> String {
        let base = proxyBaseProvider().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let ext = (record.fileName as NSString).pathExtension
        if ext.isEmpty {
            return "\(base)/local/\(record.id)"
        }
        return "\(base)/local/\(record.id).\(ext)"
    }

    func fileInfo(for rawId: String) -> OfflineFileInfo? {
        let id = Self.sanitizeId(rawId)
        stateLock.lock()
        guard var rec = records[id] else {
            stateLock.unlock()
            return nil
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let shouldTouch = nowMs - rec.accessedAt > 60_000
        if shouldTouch {
            rec.accessedAt = nowMs
            records[id] = rec
        }
        stateLock.unlock()

        let url = rootDir.appendingPathComponent(rec.fileName)
        guard FileManager.default.fileExists(atPath: url.path) else {
            _ = remove(id: id)
            return nil
        }
        if shouldTouch {
            persistManifest()
        }
        return OfflineFileInfo(fileUrl: url, mimeType: rec.mimeType, bytes: rec.bytes)
    }

    func itemDictionary(for record: OfflineMediaRecord) -> [String: Any] {
        var dict: [String: Any] = [
            "id": record.id,
            "kind": record.kind,
            "bytes": record.bytes,
            "mimeType": record.mimeType,
            "localUrl": localUrl(for: record),
            "createdAt": record.createdAt,
            "accessedAt": record.accessedAt,
        ]
        if let metaJson = record.metaJson,
           let data = metaJson.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data) {
            dict["meta"] = parsed
        }
        return dict
    }

    func get(id rawId: String) -> [String: Any]? {
        let id = Self.sanitizeId(rawId)
        stateLock.lock()
        let rec = records[id]
        stateLock.unlock()
        guard let rec else { return nil }
        let fileUrl = rootDir.appendingPathComponent(rec.fileName)
        guard FileManager.default.fileExists(atPath: fileUrl.path) else {
            _ = remove(id: id)
            return nil
        }
        return itemDictionary(for: rec)
    }

    func list(kind: String? = nil) -> [[String: Any]] {
        stateLock.lock()
        let all = Array(records.values)
        stateLock.unlock()
        return all
            .filter { kind == nil || kind!.isEmpty || $0.kind == kind }
            .sorted { $0.createdAt > $1.createdAt }
            .map { itemDictionary(for: $0) }
    }

    @discardableResult
    func remove(id rawId: String) -> Bool {
        let id = Self.sanitizeId(rawId)
        cancel(id: id)
        stateLock.lock()
        let removed = records.removeValue(forKey: id)
        stateLock.unlock()
        if let removed {
            let fileUrl = rootDir.appendingPathComponent(removed.fileName)
            try? FileManager.default.removeItem(at: fileUrl)
            persistManifest()
            return true
        }
        return false
    }

    @discardableResult
    func clearKind(_ kind: String) -> Bool {
        stateLock.lock()
        let targets = records.values.filter { $0.kind == kind }
        for rec in targets {
            records.removeValue(forKey: rec.id)
        }
        stateLock.unlock()
        for rec in targets {
            cancel(id: rec.id)
            let fileUrl = rootDir.appendingPathComponent(rec.fileName)
            try? FileManager.default.removeItem(at: fileUrl)
        }
        if !targets.isEmpty {
            persistManifest()
        }
        return true
    }

    func setCacheLimit(kind: String, maxBytes: Int64) {
        stateLock.lock()
        kindLimits[kind] = max(0, maxBytes)
        stateLock.unlock()
        pruneKindIfNeeded(kind)
    }

    func getUsage() -> [String: Any] {
        stateLock.lock()
        let all = Array(records.values)
        stateLock.unlock()
        var totalBytes: Int64 = 0
        var byKind: [String: (Int, Int64)] = [:]
        for rec in all {
            totalBytes += max(0, rec.bytes)
            let prev = byKind[rec.kind] ?? (0, 0)
            byKind[rec.kind] = (prev.0 + 1, prev.1 + max(0, rec.bytes))
        }
        var byKindDict: [String: Any] = [:]
        for (k, v) in byKind {
            byKindDict[k] = ["count": v.0, "bytes": v.1]
        }
        return [
            "totalBytes": totalBytes,
            "byKind": byKindDict,
        ]
    }

    func cancel(id rawId: String) {
        let id = Self.sanitizeId(rawId)
        stateLock.lock()
        let task = activeTasks.removeValue(forKey: id)
        stateLock.unlock()
        task?.cancel()
    }

    func download(
        id rawId: String,
        kind: String,
        urlString: String,
        headers: [String: String] = [:],
        fileName: String? = nil,
        mimeType: String? = nil,
        meta: Any? = nil
    ) async -> [String: Any] {
        let id = Self.sanitizeId(rawId)
        guard !id.isEmpty, let url = URL(string: urlString),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            return ["ok": false, "error": "无效的下载地址或标识"]
        }

        cancel(id: id)
        ensureRootDirectory()

        let metaJson: String?
        if let meta, JSONSerialization.isValidJSONObject(meta),
           let data = try? JSONSerialization.data(withJSONObject: meta),
           let str = String(data: data, encoding: .utf8) {
            metaJson = str
        } else {
            metaJson = nil
        }

        let partUrl = rootDir.appendingPathComponent("\(id).part")
        var result: [String: Any] = ["ok": false, "error": "下载未完成"]

        let workTask = Task<Void, Never> {
            defer {
                self.stateLock.lock()
                self.activeTasks.removeValue(forKey: id)
                self.stateLock.unlock()
            }

            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
            req.setValue(Self.defaultUserAgent, forHTTPHeaderField: "User-Agent")
            for (k, v) in headers {
                let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                let val = v.trimmingCharacters(in: .whitespacesAndNewlines)
                if !key.isEmpty && !val.isEmpty {
                    req.setValue(val, forHTTPHeaderField: key)
                }
            }

            do {
                let (bytesStream, response) = try await self.session.bytes(for: req)
                guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                    let msg = "上游返回 HTTP \(code)"
                    self.onEvent(["id": id, "kind": kind, "status": "error", "downloadedBytes": 0, "totalBytes": 0, "percent": 0, "message": msg])
                    result = ["ok": false, "error": msg]
                    return
                }

                let responseMime = http.value(forHTTPHeaderField: "Content-Type")?
                    .split(separator: ";").first
                    .map { String($0).trimmingCharacters(in: .whitespaces) }
                let ext = Self.inferExtension(urlString: urlString, fileName: fileName, mimeType: mimeType ?? responseMime)
                let resolvedMime = Self.inferMimeType(for: ext, fallback: mimeType ?? responseMime)
                let finalFileName = "\(id).\(ext)"
                let finalUrl = self.rootDir.appendingPathComponent(finalFileName)
                let expectedTotal = max(0, http.expectedContentLength)

                let fm = FileManager.default
                if fm.fileExists(atPath: partUrl.path) {
                    try? fm.removeItem(at: partUrl)
                }
                fm.createFile(atPath: partUrl.path, contents: nil)
                let handle = try FileHandle(forWritingTo: partUrl)
                defer { try? handle.close() }

                var downloaded: Int64 = 0
                var chunk = Data()
                chunk.reserveCapacity(64 * 1024)
                var lastEmit = Date.distantPast

                for try await byte in bytesStream {
                    if Task.isCancelled {
                        throw CancellationError()
                    }
                    chunk.append(byte)
                    if chunk.count >= 64 * 1024 {
                        try handle.write(contentsOf: chunk)
                        downloaded += Int64(chunk.count)
                        chunk.removeAll(keepingCapacity: true)
                        let now = Date()
                        if now.timeIntervalSince(lastEmit) >= 0.18 {
                            lastEmit = now
                            let pct = expectedTotal > 0 ? min(99.0, Double(downloaded) * 100.0 / Double(expectedTotal)) : 0
                            self.onEvent([
                                "id": id,
                                "kind": kind,
                                "status": "downloading",
                                "downloadedBytes": downloaded,
                                "totalBytes": expectedTotal,
                                "percent": pct,
                            ])
                        }
                    }
                }
                if !chunk.isEmpty {
                    try handle.write(contentsOf: chunk)
                    downloaded += Int64(chunk.count)
                }
                try handle.close()

                if Task.isCancelled {
                    throw CancellationError()
                }
                guard downloaded > 0 else {
                    try? fm.removeItem(at: partUrl)
                    result = ["ok": false, "error": "下载内容为空"]
                    self.onEvent(["id": id, "kind": kind, "status": "error", "downloadedBytes": 0, "totalBytes": 0, "percent": 0, "message": "下载内容为空"])
                    return
                }

                // Remove any previous file for the same id with a different extension
                self.stateLock.lock()
                let prev = self.records[id]
                self.stateLock.unlock()
                if let prev, prev.fileName != finalFileName {
                    try? fm.removeItem(at: self.rootDir.appendingPathComponent(prev.fileName))
                }
                if fm.fileExists(atPath: finalUrl.path) {
                    try? fm.removeItem(at: finalUrl)
                }
                try fm.moveItem(at: partUrl, to: finalUrl)
                var exclUrl = finalUrl
                var rv = URLResourceValues()
                rv.isExcludedFromBackup = true
                try? exclUrl.setResourceValues(rv)

                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                let record = OfflineMediaRecord(
                    id: id,
                    kind: kind,
                    fileName: finalFileName,
                    mimeType: resolvedMime,
                    bytes: downloaded,
                    createdAt: nowMs,
                    accessedAt: nowMs,
                    metaJson: metaJson
                )
                self.stateLock.lock()
                self.records[id] = record
                self.stateLock.unlock()
                self.persistManifest()
                self.pruneKindIfNeeded(kind)

                let servedUrl = self.localUrl(for: record)
                self.onEvent([
                    "id": id,
                    "kind": kind,
                    "status": "completed",
                    "downloadedBytes": downloaded,
                    "totalBytes": downloaded,
                    "percent": 100,
                    "localUrl": servedUrl,
                ])
                result = [
                    "ok": true,
                    "localUrl": servedUrl,
                    "bytes": downloaded,
                ]
            } catch is CancellationError {
                try? FileManager.default.removeItem(at: partUrl)
                self.onEvent(["id": id, "kind": kind, "status": "cancelled", "downloadedBytes": 0, "totalBytes": 0, "percent": 0])
                result = ["ok": false, "error": "已取消"]
            } catch {
                try? FileManager.default.removeItem(at: partUrl)
                let msg = error.localizedDescription
                self.onEvent(["id": id, "kind": kind, "status": "error", "downloadedBytes": 0, "totalBytes": 0, "percent": 0, "message": msg])
                result = ["ok": false, "error": msg]
            }
        }

        stateLock.lock()
        activeTasks[id] = workTask
        stateLock.unlock()

        await workTask.value
        return result
    }

    private func pruneKindIfNeeded(_ kind: String) {
        stateLock.lock()
        guard let limit = kindLimits[kind], limit > 0 else {
            stateLock.unlock()
            return
        }
        var items = records.values.filter { $0.kind == kind }
        var total = items.reduce(Int64(0)) { $0 + max(0, $1.bytes) }
        if total <= limit {
            stateLock.unlock()
            return
        }
        items.sort { $0.accessedAt < $1.accessedAt }
        var toDelete: [OfflineMediaRecord] = []
        for rec in items {
            if total <= limit { break }
            records.removeValue(forKey: rec.id)
            total -= max(0, rec.bytes)
            toDelete.append(rec)
        }
        stateLock.unlock()

        for rec in toDelete {
            try? FileManager.default.removeItem(at: rootDir.appendingPathComponent(rec.fileName))
        }
        if !toDelete.isEmpty {
            persistManifest()
        }
    }
}
