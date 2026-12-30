import SwiftUI

struct OfflineDisplayItem: Identifiable, Equatable {
    let id: String
    let kind: String
    let title: String
    let subtitle: String
    let quality: String
    let bytes: Int64
    let durationSec: Double
    let localUrl: String

    static func fromDictionary(_ dict: [String: Any]) -> OfflineDisplayItem? {
        guard let id = dict["id"] as? String,
              let kind = dict["kind"] as? String,
              let localUrl = dict["localUrl"] as? String else {
            return nil
        }
        let bytes = (dict["bytes"] as? NSNumber)?.int64Value ?? 0
        let meta = dict["meta"] as? [String: Any]
        let title = (meta?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? id
        let artist = (meta?["artist"] as? String) ?? ""
        let album = (meta?["album"] as? String) ?? ""
        let episode = (meta?["episode"] as? String) ?? ""
        let subtitleParts = [artist, album, episode].filter { !$0.isEmpty }
        let subtitle = subtitleParts.joined(separator: " · ")
        let quality = (meta?["quality"] as? String) ?? (kind == "music_cache" ? "缓存" : "本地")
        let durationSec = (meta?["durationSec"] as? NSNumber)?.doubleValue ?? 0
        return OfflineDisplayItem(
            id: id,
            kind: kind,
            title: title,
            subtitle: subtitle,
            quality: quality,
            bytes: bytes,
            durationSec: durationSec,
            localUrl: localUrl
        )
    }
}

struct OfflineLibraryView: View {
    let offlineStore: OfflineMediaStore
    let onPlayMusic: (OfflineDisplayItem) -> Void
    let onToggleMusicPlayPause: () -> Void
    let onPlayVideo: (OfflineDisplayItem) -> Void
    let onOpenCachedWebOffline: () -> Void
    let onDismiss: () -> Void

    @State private var selectedTab: Int = 0
    @State private var musicItems: [OfflineDisplayItem] = []
    @State private var videoItems: [OfflineDisplayItem] = []
    @State private var totalBytes: Int64 = 0
    @State private var currentPlayingId: String?
    @State private var isPlaying: Bool = false

    private static let bgColor = Color(red: 0.043, green: 0.051, blue: 0.071)
    private static let cardColor = Color(red: 0.086, green: 0.098, blue: 0.133)
    private static let accentColor = Color(red: 0.984, green: 0.749, blue: 0.141)

    var body: some View {
        NavigationStack {
            ZStack {
                Self.bgColor.ignoresSafeArea()

                VStack(spacing: 0) {
                    summaryBanner
                        .padding(.horizontal, 16)
                        .padding(.top, 8)

                    Picker("分类", selection: $selectedTab) {
                        Text("音乐 (\(musicItems.count))").tag(0)
                        Text("影视 (\(videoItems.count))").tag(1)
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)

                    if selectedTab == 0 {
                        musicListView
                    } else {
                        videoListView
                    }

                    if let playingId = currentPlayingId,
                       let track = musicItems.first(where: { $0.id == playingId }) {
                        miniPlayerBar(track: track)
                    }
                }
            }
            .navigationTitle("离线媒体库")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { onDismiss() }
                        .foregroundStyle(.white.opacity(0.85))
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("尝试离线打开网页书库") {
                            onDismiss()
                            onOpenCachedWebOffline()
                        }
                        if musicItems.contains(where: { $0.kind == "music_cache" }) {
                            Button("清空音乐边听边存缓存", role: .destructive) {
                                _ = offlineStore.clearKind("music_cache")
                                reloadItems()
                            }
                        }
                        Button("刷新列表") {
                            reloadItems()
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .foregroundStyle(.white.opacity(0.85))
                    }
                }
            }
            .preferredColorScheme(.dark)
            .onAppear {
                reloadItems()
            }
        }
    }

    private var summaryBanner: some View {
        HStack(spacing: 12) {
            Image(systemName: "internaldrive.fill")
                .font(.title3)
                .foregroundStyle(Self.accentColor)
            VStack(alignment: .leading, spacing: 2) {
                Text("本机离线已占用 \(Self.formatBytes(totalBytes))")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                Text("完全无网时可直接播放已离线音乐与本地视频")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.6))
            }
            Spacer()
            Button {
                onDismiss()
                onOpenCachedWebOffline()
            } label: {
                Text("离线书库")
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.white.opacity(0.1))
                    .clipShape(Capsule())
                    .foregroundStyle(.white)
            }
        }
        .padding(12)
        .background(Self.cardColor)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    @ViewBuilder
    private var musicListView: some View {
        if musicItems.isEmpty {
            VStack(spacing: 10) {
                Spacer()
                Image(systemName: "music.note.list")
                    .font(.system(size: 36))
                    .foregroundStyle(.white.opacity(0.3))
                Text("暂无离线音乐")
                    .font(.headline)
                    .foregroundStyle(.white.opacity(0.8))
                Text("联网后在音乐页点击下载按钮或播放歌曲自动「边听边存」，即可在飞行模式下直接收听。")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.5))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
                Spacer()
            }
        } else {
            List {
                ForEach(musicItems) { item in
                    Button {
                        playTrack(item)
                    } label: {
                        HStack(spacing: 12) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 8)
                                    .fill(currentPlayingId == item.id ? Self.accentColor.opacity(0.2) : Color.white.opacity(0.06))
                                    .frame(width: 40, height: 40)
                                Image(systemName: currentPlayingId == item.id && isPlaying ? "waveform" : "music.note")
                                    .foregroundStyle(currentPlayingId == item.id ? Self.accentColor : .white.opacity(0.75))
                            }
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(item.title)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(currentPlayingId == item.id ? Self.accentColor : .white)
                                        .lineLimit(1)
                                    Text(item.kind == "music_cache" ? "缓存" : item.quality)
                                        .font(.caption2.weight(.medium))
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1.5)
                                        .background(item.kind == "music" ? Color.green.opacity(0.18) : Color.white.opacity(0.1))
                                        .foregroundStyle(item.kind == "music" ? Color.green : .white.opacity(0.7))
                                        .clipShape(RoundedRectangle(cornerRadius: 4))
                                }
                                Text(item.subtitle.isEmpty ? Self.formatBytes(item.bytes) : "\(item.subtitle) · \(Self.formatBytes(item.bytes))")
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.55))
                                    .lineLimit(1)
                            }
                            Spacer()
                            Image(systemName: "play.fill")
                                .font(.caption)
                                .foregroundStyle(.white.opacity(0.45))
                        }
                    }
                    .listRowBackground(Self.cardColor)
                    .swipeActions(edge: .trailing) {
                        Button("删除", role: .destructive) {
                            _ = offlineStore.remove(id: item.id)
                            if currentPlayingId == item.id {
                                currentPlayingId = nil
                                isPlaying = false
                            }
                            reloadItems()
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
        }
    }

    @ViewBuilder
    private var videoListView: some View {
        if videoItems.isEmpty {
            VStack(spacing: 10) {
                Spacer()
                Image(systemName: "film.stack")
                    .font(.system(size: 36))
                    .foregroundStyle(.white.opacity(0.3))
                Text("暂无离线影视")
                    .font(.headline)
                    .foregroundStyle(.white.opacity(0.8))
                Text("已下载到本地的电影或剧集会显示在这里，断网时可直接唤起原生硬解播放器观看。")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.5))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
                Spacer()
            }
        } else {
            List {
                ForEach(videoItems) { item in
                    Button {
                        onPlayVideo(item)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "play.rectangle.fill")
                                .font(.title2)
                                .foregroundStyle(Self.accentColor)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.white)
                                    .lineLimit(1)
                                Text(item.subtitle.isEmpty ? Self.formatBytes(item.bytes) : "\(item.subtitle) · \(Self.formatBytes(item.bytes))")
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.55))
                                    .lineLimit(1)
                            }
                            Spacer()
                        }
                    }
                    .listRowBackground(Self.cardColor)
                    .swipeActions(edge: .trailing) {
                        Button("删除", role: .destructive) {
                            _ = offlineStore.remove(id: item.id)
                            reloadItems()
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
        }
    }

    private func miniPlayerBar(track: OfflineDisplayItem) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(track.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                if !track.subtitle.isEmpty {
                    Text(track.subtitle)
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.6))
                        .lineLimit(1)
                }
            }
            Spacer()
            Button {
                stepTrack(-1)
            } label: {
                Image(systemName: "backward.fill")
                    .font(.body)
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
            }
            Button {
                isPlaying.toggle()
                onToggleMusicPlayPause()
            } label: {
                Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                    .font(.body)
                    .foregroundStyle(.black)
                    .frame(width: 36, height: 36)
                    .background(Self.accentColor)
                    .clipShape(Circle())
            }
            Button {
                stepTrack(1)
            } label: {
                Image(systemName: "forward.fill")
                    .font(.body)
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Self.cardColor)
        .overlay(alignment: .top) {
            Divider().overlay(Color.white.opacity(0.1))
        }
    }

    private func playTrack(_ item: OfflineDisplayItem) {
        currentPlayingId = item.id
        isPlaying = true
        onPlayMusic(item)
    }

    private func stepTrack(_ delta: Int) {
        guard !musicItems.isEmpty else { return }
        let idx = musicItems.firstIndex(where: { $0.id == currentPlayingId }) ?? 0
        let next = (idx + delta + musicItems.count) % musicItems.count
        playTrack(musicItems[next])
    }

    private func reloadItems() {
        let manualMusic = offlineStore.list(kind: "music").compactMap(OfflineDisplayItem.fromDictionary)
        let cachedMusic = offlineStore.list(kind: "music_cache").compactMap(OfflineDisplayItem.fromDictionary)
        let videos = offlineStore.list(kind: "video").compactMap(OfflineDisplayItem.fromDictionary)
        musicItems = manualMusic + cachedMusic
        videoItems = videos
        let usage = offlineStore.getUsage()
        totalBytes = (usage["totalBytes"] as? NSNumber)?.int64Value ?? 0
    }

    private static func formatBytes(_ bytes: Int64) -> String {
        if bytes <= 0 { return "0 B" }
        let kb = Double(bytes) / 1024.0
        if kb < 1024.0 { return String(format: "%.1f KB", kb) }
        let mb = kb / 1024.0
        if mb < 1024.0 { return String(format: "%.1f MB", mb) }
        return String(format: "%.2f GB", mb / 1024.0)
    }
}
