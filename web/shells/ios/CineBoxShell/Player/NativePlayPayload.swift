import Foundation
import UIKit

struct ExternalSubtitleItem: Codable, Equatable, Identifiable {
    var id: String { url }
    let name: String
    let url: String
}

struct NativePlayPayload: Codable, Equatable {
    let url: String
    let headers: [String: String]
    let title: String
    let positionSec: Double
    let durationSec: Double
    let subs: [ExternalSubtitleItem]
    let hasNext: Bool
    let hasPrev: Bool

    init(
        url: String,
        headers: [String: String] = [:],
        title: String = "CineBox 播放器",
        positionSec: Double = 0,
        durationSec: Double = 0,
        subs: [ExternalSubtitleItem] = [],
        hasNext: Bool = false,
        hasPrev: Bool = false
    ) {
        self.url = url
        self.headers = headers
        self.title = title
        self.positionSec = positionSec
        self.durationSec = durationSec
        self.subs = subs
        self.hasNext = hasNext
        self.hasPrev = hasPrev
    }

    static func parse(from dictionary: [String: Any]) -> NativePlayPayload? {
        let rawUrl = (dictionary["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !rawUrl.isEmpty else { return nil }

        var headers: [String: String] = [:]
        if let rawHeaders = dictionary["headers"] as? [String: Any] {
            for (k, v) in rawHeaders {
                let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                if !key.isEmpty && !val.isEmpty {
                    headers[key] = val
                }
            }
        }

        var subs: [ExternalSubtitleItem] = []
        if let rawSubs = dictionary["subs"] as? [[String: Any]] {
            for (idx, item) in rawSubs.enumerated() {
                let subUrl = (item["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                guard !subUrl.isEmpty else { continue }
                let rawName = (item["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                subs.append(ExternalSubtitleItem(
                    name: rawName.isEmpty ? "外挂字幕 \(idx + 1)" : rawName,
                    url: subUrl
                ))
            }
        }

        let rawTitle = (dictionary["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let pos = (dictionary["positionSec"] as? NSNumber)?.doubleValue ?? 0
        let dur = (dictionary["durationSec"] as? NSNumber)?.doubleValue ?? 0
        let hasNext = (dictionary["hasNext"] as? Bool) ?? false
        let hasPrev = (dictionary["hasPrev"] as? Bool) ?? false

        return NativePlayPayload(
            url: rawUrl,
            headers: headers,
            title: rawTitle.isEmpty ? "CineBox 播放器" : rawTitle,
            positionSec: pos.isFinite && pos >= 0 ? pos : 0,
            durationSec: dur.isFinite && dur >= 0 ? dur : 0,
            subs: subs,
            hasNext: hasNext,
            hasPrev: hasPrev
        )
    }

    static func parse(fromJsonString json: String) -> NativePlayPayload? {
        guard let data = json.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return parse(from: obj)
    }
}

struct PlayerBridgeEvent {
    let type: String
    let currentTime: Double?
    let duration: Double?
    let message: String?

    init(type: String, currentTime: Double? = nil, duration: Double? = nil, message: String? = nil) {
        self.type = type
        self.currentTime = currentTime
        self.duration = duration
        self.message = message
    }

    func toJsonString() -> String {
        var dict: [String: Any] = ["type": type]
        if let currentTime, currentTime.isFinite {
            dict["currentTime"] = currentTime
        }
        if let duration, duration.isFinite {
            dict["duration"] = duration
        }
        if let message, !message.isEmpty {
            dict["message"] = message
        }
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else {
            return "{\"type\":\"\(type)\"}"
        }
        return str
    }
}

enum ExternalIosPlayerApp: String, CaseIterable, Identifiable {
    case infuse
    case vidhub
    case senplayer
    case vlc
    case nplayer

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .infuse: return "Infuse"
        case .vidhub: return "VidHub"
        case .senplayer: return "SenPlayer"
        case .vlc: return "VLC"
        case .nplayer: return "nPlayer"
        }
    }

    var urlScheme: String {
        switch self {
        case .infuse: return "infuse"
        case .vidhub: return "vidhub"
        case .senplayer: return "senplayer"
        case .vlc: return "vlc-x-callback"
        case .nplayer: return "nplayer-https"
        }
    }

    @MainActor
    var isInstalled: Bool {
        guard let checkUrl = URL(string: "\(urlScheme)://") else { return false }
        return UIApplication.shared.canOpenURL(checkUrl)
    }

    /// Build a launch URL for an external iOS player.
    /// When custom headers are required, pass the local `127.0.0.1` proxy URL so every player works seamlessly.
    func launchUrl(streamUrl: String, title: String?) -> URL? {
        let encoded = streamUrl.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? streamUrl
        switch self {
        case .infuse:
            return URL(string: "infuse://x-callback-url/play?url=\(encoded)")
        case .vidhub:
            return URL(string: "vidhub://x-callback-url/play?url=\(encoded)")
        case .senplayer:
            return URL(string: "senplayer://x-callback-url/play?url=\(encoded)")
        case .vlc:
            var str = "vlc-x-callback://x-callback-url/stream?url=\(encoded)"
            if let title, !title.isEmpty,
               let encTitle = title.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
                str += "&filename=\(encTitle)"
            }
            return URL(string: str)
        case .nplayer:
            if streamUrl.lowercased().hasPrefix("http://") {
                return URL(string: "nplayer-" + streamUrl)
            }
            if streamUrl.lowercased().hasPrefix("https://") {
                return URL(string: "nplayer-" + streamUrl)
            }
            return URL(string: "nplayer-http://\(streamUrl)")
        }
    }
}
