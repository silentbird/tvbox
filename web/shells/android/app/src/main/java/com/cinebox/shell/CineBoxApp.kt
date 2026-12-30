package com.cinebox.shell

import android.app.Application
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

data class PlayerBridgeEvent(
    val type: String,
    val currentTime: Double? = null,
    val duration: Double? = null,
    val message: String? = null,
    val episodeIndex: Int? = null
) {
    fun toJsonObject(): JSONObject {
        val obj = JSONObject()
        obj.put("type", type)
        if (episodeIndex != null) obj.put("episodeIndex", episodeIndex)
        if (currentTime != null && !currentTime.isNaN() && !currentTime.isInfinite()) {
            obj.put("currentTime", currentTime)
        }
        if (duration != null && !duration.isNaN() && !duration.isInfinite()) {
            obj.put("duration", duration)
        }
        if (!message.isNullOrBlank()) {
            obj.put("message", message)
        }
        return obj
    }
}

object PlayerEventBus {
    private val pendingEvents = CopyOnWriteArrayList<PlayerBridgeEvent>()

    @Volatile
    private var listener: ((PlayerBridgeEvent) -> Unit)? = null

    fun setListener(l: ((PlayerBridgeEvent) -> Unit)?) {
        listener = l
        if (l != null && pendingEvents.isNotEmpty()) {
            val drained = pendingEvents.toList()
            pendingEvents.clear()
            drained.forEach { l.invoke(it) }
        }
    }

    fun emit(event: PlayerBridgeEvent) {
        val current = listener
        if (current != null) {
            current.invoke(event)
        } else {
            pendingEvents.add(event)
            if (pendingEvents.size > 32) {
                pendingEvents.removeAt(0)
            }
        }
    }
}

class CineBoxApp : Application() {

    lateinit var configStore: ServerConfigStore
        private set

    lateinit var networkResilience: NetworkResilience
        private set

    lateinit var localStreamProxy: LocalStreamProxy
        private set

    lateinit var dlnaCastManager: DlnaCastManager
        private set

    lateinit var offlineMediaManager: OfflineMediaManager
        private set

    override fun onCreate() {
        super.onCreate()
        configStore = ServerConfigStore(this)
        networkResilience = NetworkResilience()
        localStreamProxy = LocalStreamProxy(
            configProvider = { configStore.load() },
            networkResilience = networkResilience
        )
        // Start local 127.0.0.1 streaming proxy immediately so WebView always has a live port
        localStreamProxy.start()
        offlineMediaManager = OfflineMediaManager(
            context = this,
            proxyBaseProvider = { localStreamProxy.getBaseUrl() }
        )
        localStreamProxy.setOfflineManager(offlineMediaManager)
        dlnaCastManager = DlnaCastManager(this, localStreamProxy)
    }

    override fun onTerminate() {
        localStreamProxy.stop()
        super.onTerminate()
    }
}
