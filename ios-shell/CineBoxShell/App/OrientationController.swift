import UIKit

@MainActor
final class OrientationController {
    static let shared = OrientationController()

    var allowLandscape: Bool = false

    var currentMask: UIInterfaceOrientationMask {
        if UIDevice.current.userInterfaceIdiom == .pad {
            return .all
        }
        return allowLandscape ? .allButUpsideDown : .portrait
    }

    func requestOrientation(_ mask: UIInterfaceOrientationMask, in scene: UIWindowScene?) {
        guard let scene else { return }
        let prefs = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: mask)
        scene.requestGeometryUpdate(prefs) { _ in }
        scene.windows.forEach { window in
            window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
        }
    }
}
