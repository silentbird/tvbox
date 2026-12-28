package com.cinebox.shell

import android.content.Intent
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.cinebox.shell.databinding.ActivityServerSettingsBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class ServerSettingsActivity : AppCompatActivity() {

    private lateinit var binding: ActivityServerSettingsBinding
    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var diagnosticJob: Job? = null

    private val app: CineBoxApp
        get() = application as CineBoxApp

    private val endpoints = mutableListOf<ServerEndpoint>()
    private var activeEndpointId: String? = null
    private val lastDiagnostics = linkedMapOf<String, EndpointDiagnostic>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityServerSettingsBinding.inflate(layoutInflater)
        setContentView(binding.root)

        val current = app.configStore.load()
        endpoints.addAll(current.endpoints)
        activeEndpointId = current.activeEndpointId ?: endpoints.firstOrNull()?.id

        bindNetworkOptions(current)
        bindButtons()
        updateProxyStatusBanner()
        renderEndpointsList()
        if (DeviceUtils.isAndroidTv(this)) {
            if (endpoints.isEmpty()) binding.btnAddEndpoint.requestFocus()
            else binding.btnSaveConnect.requestFocus()
        }
    }

    override fun onDestroy() {
        diagnosticJob?.cancel()
        uiScope.cancel()
        super.onDestroy()
    }

    private fun updateProxyStatusBanner() {
        val isTv = DeviceUtils.isAndroidTv(this)
        val deviceLabel = when {
            isTv -> "Android TV 模式"
            DeviceUtils.isTablet(this) -> "平板模式"
            else -> "手机模式"
        }
        val proxyUrl = app.localStreamProxy.getBaseUrl()
        binding.proxyStatusText.text =
            "运行模式：$deviceLabel  |  内置本地直连代理：$proxyUrl（0 插件 / 0 VPS 媒体流量）"
    }

    private fun bindNetworkOptions(config: ServerConfig) {
        when (config.dohProvider) {
            DohProvider.SYSTEM -> binding.radioDohSystem.isChecked = true
            DohProvider.ALIDNS -> binding.radioDohAliDns.isChecked = true
            DohProvider.DNSPOD -> binding.radioDohDnsPod.isChecked = true
        }
        binding.checkboxPreferIpv4.isChecked = config.preferIpv4
        binding.editPreferredIps.setText(ServerConfigStore.formatPreferredIpsText(config.preferredIps))
    }

    private fun bindButtons() {
        binding.btnBack.setOnClickListener { finish() }
        binding.btnAddEndpoint.setOnClickListener { showEditEndpointDialog(null) }
        binding.btnRunDiagnostic.setOnClickListener { runNetworkDiagnostic() }
        binding.btnSaveConnect.setOnClickListener { saveAndConnect() }
    }

    private fun buildCurrentConfigFromUi(): ServerConfig {
        val doh = when (binding.dohRadioGroup.checkedRadioButtonId) {
            R.id.radioDohSystem -> DohProvider.SYSTEM
            R.id.radioDohDnsPod -> DohProvider.DNSPOD
            else -> DohProvider.ALIDNS
        }
        val preferredIps = ServerConfigStore.parsePreferredIpsText(
            binding.editPreferredIps.text?.toString().orEmpty()
        )
        val validActive = endpoints.firstOrNull { it.id == activeEndpointId }?.id
            ?: endpoints.firstOrNull()?.id
        return ServerConfig(
            endpoints = endpoints.toList(),
            activeEndpointId = validActive,
            dohProvider = doh,
            preferIpv4 = binding.checkboxPreferIpv4.isChecked,
            preferredIps = preferredIps
        )
    }

    private fun renderEndpointsList() {
        binding.endpointsContainer.removeAllViews()
        binding.emptyEndpointsText.visibility = if (endpoints.isEmpty()) View.VISIBLE else View.GONE

        val inflater = LayoutInflater.from(this)
        endpoints.forEachIndexed { index, endpoint ->
            val itemView = inflater.inflate(R.layout.item_endpoint, binding.endpointsContainer, false)
            val nameTv = itemView.findViewById<TextView>(R.id.endpointName)
            val activeBadge = itemView.findViewById<TextView>(R.id.endpointActiveBadge)
            val urlTv = itemView.findViewById<TextView>(R.id.endpointUrl)
            val diagTv = itemView.findViewById<TextView>(R.id.endpointDiagLine)
            val btnUse = itemView.findViewById<TextView>(R.id.btnUseEndpoint)
            val btnUp = itemView.findViewById<TextView>(R.id.btnMoveUp)
            val btnDown = itemView.findViewById<TextView>(R.id.btnMoveDown)
            val btnEdit = itemView.findViewById<TextView>(R.id.btnEditEndpoint)
            val btnDelete = itemView.findViewById<TextView>(R.id.btnDeleteEndpoint)

            nameTv.text = "${index + 1}. ${endpoint.name}"
            urlTv.text = endpoint.url
            val isActive = endpoint.id == activeEndpointId
            activeBadge.visibility = if (isActive) View.VISIBLE else View.GONE
            btnUse.text = if (isActive) "已选中" else "设为当前"

            val diag = lastDiagnostics[endpoint.id]
            if (diag != null) {
                diagTv.visibility = View.VISIBLE
                diagTv.text = diag.formatSummaryLine()
                diagTv.setTextColor(
                    ContextCompat.getColor(
                        this,
                        if (diag.ok) R.color.cinebox_ok else R.color.cinebox_error
                    )
                )
            } else {
                diagTv.visibility = View.GONE
            }

            btnUse.setOnClickListener {
                activeEndpointId = endpoint.id
                renderEndpointsList()
            }

            btnUp.isEnabled = index > 0
            btnUp.alpha = if (index > 0) 1f else 0.4f
            btnUp.setOnClickListener {
                if (index > 0) {
                    val item = endpoints.removeAt(index)
                    endpoints.add(index - 1, item)
                    renderEndpointsList()
                }
            }

            btnDown.isEnabled = index < endpoints.lastIndex
            btnDown.alpha = if (index < endpoints.lastIndex) 1f else 0.4f
            btnDown.setOnClickListener {
                if (index < endpoints.lastIndex) {
                    val item = endpoints.removeAt(index)
                    endpoints.add(index + 1, item)
                    renderEndpointsList()
                }
            }

            btnEdit.setOnClickListener {
                showEditEndpointDialog(endpoint)
            }

            btnDelete.setOnClickListener {
                endpoints.removeAt(index)
                lastDiagnostics.remove(endpoint.id)
                if (activeEndpointId == endpoint.id) {
                    activeEndpointId = endpoints.firstOrNull()?.id
                }
                renderEndpointsList()
            }

            binding.endpointsContainer.addView(itemView)
        }
    }

    private fun showEditEndpointDialog(existing: ServerEndpoint?) {
        val dialogView = LayoutInflater.from(this).inflate(R.layout.dialog_edit_endpoint, null)
        val nameInput = dialogView.findViewById<EditText>(R.id.inputEndpointName)
        val urlInput = dialogView.findViewById<EditText>(R.id.inputEndpointUrl)

        if (existing != null) {
            nameInput.setText(existing.name)
            urlInput.setText(existing.url)
        }

        AlertDialog.Builder(this, androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert)
            .setTitle(if (existing == null) "添加服务器线路" else "编辑服务器线路")
            .setView(dialogView)
            .setPositiveButton("确定") { _, _ ->
                val rawUrl = urlInput.text?.toString().orEmpty().trim()
                val normalized = ServerConfigStore.normalizeUrl(rawUrl)
                if (normalized.isBlank()) {
                    Toast.makeText(this, "请输入有效的服务器 URL", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val name = nameInput.text?.toString().orEmpty().trim().ifBlank { normalized }
                if (existing == null) {
                    val ep = ServerEndpoint(name = name, url = normalized, enabled = true)
                    endpoints.add(ep)
                    if (activeEndpointId == null) {
                        activeEndpointId = ep.id
                    }
                } else {
                    val idx = endpoints.indexOfFirst { it.id == existing.id }
                    if (idx >= 0) {
                        endpoints[idx] = existing.copy(name = name, url = normalized)
                    }
                }
                renderEndpointsList()
                if (DeviceUtils.isAndroidTv(this)) binding.btnSaveConnect.requestFocus()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun runNetworkDiagnostic() {
        if (endpoints.isEmpty()) {
            Toast.makeText(this, "请先至少添加一个服务器线路", Toast.LENGTH_SHORT).show()
            return
        }
        diagnosticJob?.cancel()
        val cfg = buildCurrentConfigFromUi()
        binding.btnRunDiagnostic.text = "诊断中…"
        binding.btnRunDiagnostic.isEnabled = false
        binding.diagnosticSummaryText.visibility = View.VISIBLE
        binding.diagnosticSummaryText.text =
            "正在并发探测 ${cfg.endpoints.size} 条线路（DoH=${cfg.dohProvider.label}, IPv4优先=${cfg.preferIpv4}）…"

        diagnosticJob = uiScope.launch {
            val results = cfg.endpoints.map { ep ->
                async(Dispatchers.IO) { app.networkResilience.runDiagnostic(ep, cfg) }
            }.awaitAll()

            lastDiagnostics.clear()
            results.forEach { lastDiagnostics[it.endpoint.id] = it }

            val fastest = results.filter { it.ok }.minByOrNull { it.totalMs }
            if (fastest != null) {
                activeEndpointId = fastest.endpoint.id
            }

            val report = buildString {
                appendLine("网络诊断报告（DoH: ${cfg.dohProvider.label}, IPv4优先: ${cfg.preferIpv4}）")
                appendLine("--------------------------------------------------")
                results.forEach { r ->
                    appendLine("${r.endpoint.name} (${r.endpoint.url})")
                    appendLine("  ${r.formatSummaryLine()}")
                }
                if (fastest != null) {
                    appendLine("--------------------------------------------------")
                    append("推荐最快线路：${fastest.endpoint.name} (${fastest.totalMs}ms) — 已自动选中")
                } else {
                    appendLine("--------------------------------------------------")
                    append("暂未检测到可达线路，请检查服务器 URL 或网络策略。")
                }
            }
            binding.diagnosticSummaryText.text = report
            binding.btnRunDiagnostic.text = getString(R.string.btn_run_diagnostic)
            binding.btnRunDiagnostic.isEnabled = true
            renderEndpointsList()
        }
    }

    private fun saveAndConnect() {
        val cfg = buildCurrentConfigFromUi()
        app.configStore.save(cfg)
        val selectedUrl = cfg.activeEndpoint()?.url
        val data = Intent().apply {
            if (!selectedUrl.isNullOrBlank()) {
                putExtra(EXTRA_SELECTED_URL, selectedUrl)
            }
        }
        setResult(RESULT_OK, data)
        finish()
    }

    companion object {
        const val EXTRA_SELECTED_URL = "selected_url"
    }
}
