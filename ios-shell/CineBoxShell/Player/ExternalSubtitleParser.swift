import Foundation

struct SubtitleCue: Equatable {
    let startSec: Double
    let endSec: Double
    let text: String
}

enum ExternalSubtitleParser {
    static func parse(text: String) -> [SubtitleCue] {
        let normalized = text
            .replacingOccurrences(of: "\u{FEFF}", with: "")
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")

        if normalized.contains("[Events]") && normalized.contains("Dialogue:") {
            return parseAss(normalized)
        }
        return parseSrtOrVtt(normalized)
    }

    static func parseSrtOrVtt(_ text: String) -> [SubtitleCue] {
        let blocks = text.components(separatedBy: "\n\n")
        var cues: [SubtitleCue] = []
        cues.reserveCapacity(blocks.count)

        for block in blocks {
            let lines = block
                .split(separator: "\n", omittingEmptySubsequences: true)
                .map { String($0).trimmingCharacters(in: .whitespaces) }
            guard !lines.isEmpty else { continue }

            guard let timeLineIndex = lines.firstIndex(where: { $0.contains("-->") }) else {
                continue
            }
            let timeParts = lines[timeLineIndex].components(separatedBy: "-->")
            guard timeParts.count >= 2,
                  let start = parseTimestamp(timeParts[0]),
                  let end = parseTimestamp(timeParts[1].components(separatedBy: .whitespaces).first(where: { !$0.isEmpty }) ?? "") else {
                continue
            }

            let bodyLines = lines[(timeLineIndex + 1)...]
            let rawBody = bodyLines.joined(separator: "\n")
            let cleanBody = stripTags(rawBody)
            guard !cleanBody.isEmpty else { continue }
            cues.append(SubtitleCue(startSec: start, endSec: max(end, start + 0.2), text: cleanBody))
        }
        return cues.sorted { $0.startSec < $1.startSec }
    }

    static func parseAss(_ text: String) -> [SubtitleCue] {
        var cues: [SubtitleCue] = []
        var textFieldIndex = 9
        var startFieldIndex = 1
        var endFieldIndex = 2

        for line in text.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("Format:") {
                let fields = trimmed
                    .dropFirst("Format:".count)
                    .split(separator: ",")
                    .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
                if let s = fields.firstIndex(of: "start") { startFieldIndex = s }
                if let e = fields.firstIndex(of: "end") { endFieldIndex = e }
                if let t = fields.firstIndex(of: "text") { textFieldIndex = t }
                continue
            }
            guard trimmed.hasPrefix("Dialogue:") else { continue }
            let payload = String(trimmed.dropFirst("Dialogue:".count)).trimmingCharacters(in: .whitespaces)
            let parts = splitAssDialogue(payload, maxCommas: textFieldIndex)
            guard parts.count > max(startFieldIndex, endFieldIndex, textFieldIndex),
                  let start = parseTimestamp(parts[startFieldIndex]),
                  let end = parseTimestamp(parts[endFieldIndex]) else {
                continue
            }
            var body = parts[textFieldIndex]
            body = body.replacingOccurrences(of: #"\{[^}]*\}"#, with: "", options: .regularExpression)
            body = body.replacingOccurrences(of: "\\N", with: "\n")
            body = body.replacingOccurrences(of: "\\n", with: "\n")
            body = body.replacingOccurrences(of: "\\h", with: " ")
            body = body.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !body.isEmpty else { continue }
            cues.append(SubtitleCue(startSec: start, endSec: max(end, start + 0.2), text: body))
        }
        return cues.sorted { $0.startSec < $1.startSec }
    }

    static func activeText(in cues: [SubtitleCue], at timeSec: Double) -> String? {
        guard !cues.isEmpty else { return nil }
        let matched = cues.filter { timeSec >= $0.startSec && timeSec <= $0.endSec }
        guard !matched.isEmpty else { return nil }
        return matched.map(\.text).joined(separator: "\n")
    }

    private static func splitAssDialogue(_ input: String, maxCommas: Int) -> [String] {
        var result: [String] = []
        var current = ""
        var commaCount = 0
        for ch in input {
            if ch == "," && commaCount < maxCommas {
                result.append(current)
                current = ""
                commaCount += 1
            } else {
                current.append(ch)
            }
        }
        result.append(current)
        return result
    }

    static func parseTimestamp(_ raw: String) -> Double? {
        let cleaned = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: ",", with: ".")
        let parts = cleaned.split(separator: ":")
        guard parts.count == 2 || parts.count == 3 else { return nil }

        if parts.count == 3 {
            guard let h = Double(parts[0]), let m = Double(parts[1]), let s = Double(parts[2]) else { return nil }
            return h * 3600 + m * 60 + s
        } else {
            guard let m = Double(parts[0]), let s = Double(parts[1]) else { return nil }
            return m * 60 + s
        }
    }

    private static func stripTags(_ input: String) -> String {
        input
            .replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\{\\[^}]+\}"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
