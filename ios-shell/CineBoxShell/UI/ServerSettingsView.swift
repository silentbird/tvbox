import SwiftUI
import WebKit

struct ServerSettingsView: View {
    let configStore: ServerConfigStore
    let networkResilience: NetworkResilience
    let localStreamProxy: LocalStreamProxy
    let onApply: (_ forcedUrl: String?) -> Void
    let onDismiss: () -> Void

    @State private var config: ServerConfig = ServerConfig()
    @State private var preferredIpsText: String = ""
    @State private var diagnostics: [String: EndpointDiagnostic] = [:]
    @State private var isTesting = false
    @State private var statusBanner: String?

    @State private var editingEndpoint: ServerEndpoint?
    @State private var isAddingEndpoint = false
    @State private var draftName = ""
    @State private var draftUrl = ""
    @State private var draftEnabled = true

    var body: some View {
        NavigationStack {
            List {
                endpointsSection
                diagnosticsSection
                networkSection
                playerSection
                maintenanceSection
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Color(red: 0.043, green: 0.051, blue: 0.071))
            .navigationTitle("服务器与客户端设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") {
                        onDismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存并连接") {
                        saveConfig()
                        onApply(nil)
                    }
                    .fontWeight(.semibold)
                }
            }
            .onAppear {
                let loaded = configStore.load()
                config = loaded
                preferredIpsText = ServerConfigStore.formatPreferredIpsText(loaded.preferredIps)
            }
            .sheet(isPresented: $isAddingEndpoint) {
                endpointEditorSheet(title: "添加服务器线路", isNew: true)
            }
            .sheet(item: $editingEndpoint) { _ in
                endpointEditorSheet(title: "编辑服务器线路", isNew: false)
            }
        }
        .preferredColorScheme(.dark)
    }

    // MARK: - Sections

    private var endpointsSection: some View {
        Section {
            if config.endpoints.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("尚未配置 CineBox 服务端地址")
                        .font(.subheadline.weight(.medium))
                        .foregroundColor(.white)
                    Text("支持同时添加 Cloudflare 主域名、IPv6 DDNS、Tailscale 或局域网地址，启动时将并发测速并自动选择最快节点。")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
                .padding(.vertical, 4)
            } else {
                ForEach(config.endpoints) { endpoint in
                    endpointRow(endpoint)
                }
                .onDelete { offsets in
                    config.endpoints.remove(atOffsets: offsets)
                    saveConfig()
                }
            }

            Button {
                draftName = ""
                draftUrl = ""
                draftEnabled = true
                isAddingEndpoint = true
            } label: {
                Label("添加服务器线路", systemImage: "plus.circle.fill")
                    .foregroundColor(.accentColor)
            }
        } header: {
            Text("服务器线路（多入口自动择优）")
        } footer: {
            Text("点击任意线路可立即切换并连接；左滑可删除。")
        }
    }

    private func endpointRow(_ endpoint: ServerEndpoint) -> some View {
        let isActive = config.activeEndpointId == endpoint.id
        let diag = diagnostics[endpoint.id]

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                Image(systemName: isActive ? "checkmark.circle.fill" : (endpoint.enabled ? "circle" : "nosign"))
                    .foregroundColor(isActive ? .green : (endpoint.enabled ? .secondary : .gray))

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(endpoint.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundColor(endpoint.enabled ? .white : .secondary)
                        if isActive {
                            Text("当前")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.green.opacity(0.2))
                                .foregroundColor(.green)
                                .clipShape(Capsule())
                        }
                    }
                    Text(endpoint.url)
                        .font(.caption.monospaced())
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                }

                Spacer()

                if let diag {
                    Text(diag.ok ? "\(diag.totalMs)ms" : "超时")
                        .font(.caption.monospacedDigit().weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(diag.ok ? Color.green.opacity(0.18) : Color.red.opacity(0.18))
                        .foregroundColor(diag.ok ? .green : .red)
                        .clipShape(Capsule())
                }
            }

            if let diag {
                Text(diag.formatSummaryLine())
                    .font(.caption2.monospaced())
                    .foregroundColor(diag.ok ? .green.opacity(0.85) : .red.opacity(0.85))
            }

            HStack(spacing: 14) {
                Button("立即连接") {
                    config.activeEndpointId = endpoint.id
                    saveConfig()
                    onApply(endpoint.url)
                }
                .font(.caption.weight(.semibold))
                .foregroundColor(.accentColor)
                .buttonStyle(.borderless)

                Button("编辑") {
                    draftName = endpoint.name
                    draftUrl = endpoint.url
                    draftEnabled = endpoint.enabled
                    editingEndpoint = endpoint
                }
                .font(.caption)
                .foregroundColor(.secondary)
                .buttonStyle(.borderless)
            }
            .padding(.top, 2)
        }
        .padding(.vertical, 4)
    }

    private var diagnosticsSection: some View {
        Section {
            Button {
                runDiagnostics()
            } label: {
                HStack {
                    Label(isTesting ? "正在四阶段网络诊断…" : "一键并发测速与四阶段诊断", systemImage: "stethoscope")
                    Spacer()
                    if isTesting {
                        ProgressView()
                    }
                }
            }
            .disabled(isTesting || config.endpoints.isEmpty)

            if let statusBanner {
                Text(statusBanner)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }
        } header: {
            Text("网络诊断 (DNS / TCP / TLS / HTTP)")
        }
    }

    private var networkSection: some View {
        Section {
            Picker("DoH 解析源", selection: $config.dohProvider) {
                ForEach(DohProvider.allCases) { provider in
                    Text(provider.label).tag(provider)
                }
            }

            Toggle("优先 IPv4 地址", isOn: $config.preferIpv4)

            VStack(alignment: .leading, spacing: 6) {
                Text("优选 IP 映射（每行一条：域名=IP）")
                    .font(.caption)
                    .foregroundColor(.secondary)
                TextEditor(text: $preferredIpsText)
                    .font(.caption.monospaced())
                    .frame(minHeight: 68)
                    .scrollContentBackground(.hidden)
                    .padding(6)
                    .background(Color.black.opacity(0.35))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            }
            .padding(.vertical, 4)
        } header: {
            Text("移动网络与 DoH 诊断配置")
        } footer: {
            Text("示例：tv.example.com=104.16.132.229。DoH 与优选 IP 用于测速诊断与线路择优。")
        }
    }

    private var playerSection: some View {
        Section {
            Picker("原生播放器内核", selection: $config.playerEngine) {
                ForEach(PlayerEnginePreference.allCases) { pref in
                    Text(pref.label).tag(pref)
                }
            }
            Text(config.playerEngine.detail)
                .font(.caption)
                .foregroundColor(.secondary)
            HStack {
                Text("KSPlayer (FFmpeg) 内核")
                Spacer()
                Text(ShellEngineKind.isKSPlayerAvailable ? "已内置" : "未编译（纯 AVPlayer 模式）")
                    .font(.caption)
                    .foregroundColor(ShellEngineKind.isKSPlayerAvailable ? .green : .orange)
            }
        } header: {
            Text("原生播放器设置")
        }
    }

    private var maintenanceSection: some View {
        Section {
            HStack {
                Text("本机直连代理")
                Spacer()
                Text(localStreamProxy.getBaseUrl())
                    .font(.caption.monospaced())
                    .foregroundColor(.green)
            }

            Button(role: .destructive) {
                clearWebCache()
            } label: {
                Label("清理 WebView 缓存（保留登录 Cookie）", systemImage: "trash")
            }
        } header: {
            Text("运行状态与维护")
        }
    }

    // MARK: - Endpoint Editor Sheet

    private func endpointEditorSheet(title: String, isNew: Bool) -> some View {
        NavigationStack {
            Form {
                Section("线路信息") {
                    TextField("线路名称（如：Cloudflare 主线 / 局域网）", text: $draftName)
                    TextField("服务地址（如：https://cinebox.example.com）", text: $draftUrl)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Toggle("启用该线路", isOn: $draftEnabled)
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        isAddingEndpoint = false
                        editingEndpoint = nil
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let normalized = ServerConfigStore.normalizeUrl(draftUrl)
                        guard !normalized.isEmpty else { return }
                        let finalName = draftName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            ? normalized
                            : draftName.trimmingCharacters(in: .whitespacesAndNewlines)

                        if isNew {
                            let newEp = ServerEndpoint(name: finalName, url: normalized, enabled: draftEnabled)
                            config.endpoints.append(newEp)
                            if config.activeEndpointId == nil {
                                config.activeEndpointId = newEp.id
                            }
                            isAddingEndpoint = false
                        } else if let editing = editingEndpoint,
                                  let idx = config.endpoints.firstIndex(where: { $0.id == editing.id }) {
                            config.endpoints[idx].name = finalName
                            config.endpoints[idx].url = normalized
                            config.endpoints[idx].enabled = draftEnabled
                            editingEndpoint = nil
                        }
                        saveConfig()
                    }
                    .disabled(draftUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .preferredColorScheme(.dark)
    }

    // MARK: - Helpers

    private func saveConfig() {
        config.preferredIps = ServerConfigStore.parsePreferredIpsText(preferredIpsText)
        configStore.save(config)
    }

    private func runDiagnostics() {
        saveConfig()
        isTesting = true
        statusBanner = "正在并发探测 \(config.endpoints.filter(\.enabled).count) 条启用线路…"
        let snapshot = config
        Task {
            let result = await networkResilience.selectFastestEndpoint(config: snapshot)
            await MainActor.run {
                var map: [String: EndpointDiagnostic] = [:]
                for d in result.diagnostics {
                    map[d.endpoint.id] = d
                }
                diagnostics = map
                isTesting = false
                if let best = result.best, let bestDiag = map[best.id] {
                    statusBanner = "最快可用线路：\(best.name) (\(bestDiag.totalMs)ms)"
                } else {
                    statusBanner = "所有线路均未通过健康检查，请核对地址或网络环境。"
                }
            }
        }
    }

    private func clearWebCache() {
        let types: Set<String> = [
            WKWebsiteDataTypeDiskCache,
            WKWebsiteDataTypeMemoryCache,
            WKWebsiteDataTypeFetchCache,
        ]
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) {
            statusBanner = "已清理 WebView 缓存（已保留登录状态与 Cookie）。"
        }
    }
}
