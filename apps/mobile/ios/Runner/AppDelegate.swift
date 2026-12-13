import Flutter
import UIKit
import StoreKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if #available(iOS 15.0, *), let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "SkillStore") {
      let channel = FlutterMethodChannel(name: "skill/store", binaryMessenger: registrar.messenger())
      let store = SkillStore(channel)
      channel.setMethodCallHandler { call, reply in
        Task { @MainActor in await store.handle(call, reply) }
      }
    }
  }
}

@available(iOS 15.0, *)
@MainActor
private final class SkillStore {
  private let channel: FlutterMethodChannel
  private var updates: Task<Void, Never>?

  init(_ channel: FlutterMethodChannel) { self.channel = channel }

  private func proof(_ result: VerificationResult<Transaction>) -> [String: String]? {
    guard case .verified(let tx) = result, let token = tx.appAccountToken else { return nil }
    return ["id": String(tx.id), "token": token.uuidString.lowercased(),
            "jws": result.jwsRepresentation, "product": tx.productID]
  }

  func handle(_ call: FlutterMethodCall, _ reply: @escaping FlutterResult) async {
    let args = call.arguments as? [String: String] ?? [:]
    let failure = FlutterError(code: "STORE", message: "无法完成购买", details: nil)
    do {
      switch call.method {
      case "unfinished":
        if updates == nil {
          updates = Task { [weak self] in
            for await result in Transaction.updates {
              if let payload = self?.proof(result) {
                self?.channel.invokeMethod("update", arguments: payload)
              }
            }
          }
        }
        var pending = [[String: String]]()
        for await entry in Transaction.unfinished {
          if let data = proof(entry) { pending.append(data) }
        }
        reply(pending)
      case "buy":
        guard let id = args["product"], let token = UUID(uuidString: args["token"] ?? ""),
              let product = try await Product.products(for: [id]).first
        else { reply(failure); return }
        switch try await product.purchase(options: [.appAccountToken(token)]) {
        case .success(let result):
          guard let data = proof(result) else { reply(failure); return }
          reply(data)
        case .userCancelled: reply(["state": "cancelled"])
        case .pending: reply(["state": "pending"])
        @unknown default: reply(failure)
        }
      case "finish":
        for await entry in Transaction.unfinished {
          if case .verified(let tx) = entry, String(tx.id) == args["id"],
             tx.appAccountToken?.uuidString.lowercased() == args["token"] {
            await tx.finish()
            break
          }
        }
        reply(nil)
      default: reply(FlutterMethodNotImplemented)
      }
    } catch { reply(failure) }
  }
}
