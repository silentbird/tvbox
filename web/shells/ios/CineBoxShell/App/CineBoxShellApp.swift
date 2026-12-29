import AVFoundation
import SwiftUI
import UIKit

@MainActor
final class ShellShortcutCoordinator {
    static let shared = ShellShortcutCoordinator()
    static let serverSettingsShortcutType = "com.cinebox.shell.openServerSettings"
    static let openServerSettingsNotification = Notification.Name("com.cinebox.shell.openServerSettings")

    private var pendingOpenServerSettings = false

    func requestOpenServerSettings() {
        pendingOpenServerSettings = true
        NotificationCenter.default.post(name: Self.openServerSettingsNotification, object: nil)
    }

    func consumePendingOpenServerSettings() -> Bool {
        guard pendingOpenServerSettings else { return false }
        pendingOpenServerSettings = false
        return true
    }
}

final class ShellSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        if connectionOptions.shortcutItem?.type == ShellShortcutCoordinator.serverSettingsShortcutType {
            Task { @MainActor in
                ShellShortcutCoordinator.shared.requestOpenServerSettings()
            }
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        guard shortcutItem.type == ShellShortcutCoordinator.serverSettingsShortcutType else {
            completionHandler(false)
            return
        }
        Task { @MainActor in
            ShellShortcutCoordinator.shared.requestOpenServerSettings()
        }
        completionHandler(true)
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    let configStore = ServerConfigStore()
    let networkResilience = NetworkResilience()
    lazy var localStreamProxy: LocalStreamProxy = LocalStreamProxy(
        configProvider: { [weak self] in self?.configStore.load() ?? ServerConfig() },
        networkResilience: networkResilience
    )

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        configureAudioSession()
        localStreamProxy.start()
        return true
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        localStreamProxy.ensureRunning()
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        localStreamProxy.ensureRunning()
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if options.shortcutItem?.type == ShellShortcutCoordinator.serverSettingsShortcutType {
            Task { @MainActor in
                ShellShortcutCoordinator.shared.requestOpenServerSettings()
            }
        }
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = ShellSceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        MainActor.assumeIsolated {
            OrientationController.shared.currentMask
        }
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .moviePlayback, options: [.allowAirPlay, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            // Non-fatal on simulator or restricted audio route
        }
    }
}

@main
struct CineBoxShellApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            WebShellContainerView(
                configStore: appDelegate.configStore,
                networkResilience: appDelegate.networkResilience,
                localStreamProxy: appDelegate.localStreamProxy
            )
            .ignoresSafeArea()
            .preferredColorScheme(.dark)
        }
    }
}

private struct WebShellContainerView: UIViewControllerRepresentable {
    let configStore: ServerConfigStore
    let networkResilience: NetworkResilience
    let localStreamProxy: LocalStreamProxy

    func makeUIViewController(context: Context) -> WebShellViewController {
        WebShellViewController(
            configStore: configStore,
            networkResilience: networkResilience,
            localStreamProxy: localStreamProxy
        )
    }

    func updateUIViewController(_ uiViewController: WebShellViewController, context: Context) {}
}
