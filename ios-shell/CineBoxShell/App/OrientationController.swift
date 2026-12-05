import UIKit

@MainActor
final class OrientationController {
    static let shared = OrientationController()

    var allowLandscape: Bool = false
    var webLandscapeMode: Bool = false

    var currentMask: UIInterfaceOrientationMask {
        if UIDevice.current.userInterfaceIdiom == .pad {
            return .all
        }
        if webLandscapeMode {
            return .landscape
        }
        return allowLandscape ? .allButUpsideDown : .portrait
    }

    func setWebLandscape(_ enabled: Bool, in scene: UIWindowScene?) {
        webLandscapeMode = enabled
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        // 传入 .landscape：在竖屏态立即平滑转入横屏，同时允许左右水平重力感应自由翻转
        requestOrientation(enabled ? .landscape : .portrait, in: scene)
    }

    func requestOrientation(_ mask: UIInterfaceOrientationMask, in scene: UIWindowScene?) {
        guard let scene else { return }
        scene.windows.forEach { window in
            window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
        }
        let prefs = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: mask)
        scene.requestGeometryUpdate(prefs) { _ in }
    }
}
