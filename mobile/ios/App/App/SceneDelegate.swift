import UIKit
import Capacitor
import Speech
import AVFoundation

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = MainViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

// The app's own plugins live in this file so the Xcode project needs no extra entries.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(VoiceInputPlugin())
    }
}

// Voice input for the AI counselor: Apple's speech recognizer turns speech into text while the student talks.
// JS: Capacitor.Plugins.VoiceInput.start({language:'ko-KR'}) · stop() · events 'partial' {text, final} and 'end'
@objc(VoiceInputPlugin)
public class VoiceInputPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VoiceInputPlugin"
    public let jsName = "VoiceInput"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    @objc func start(_ call: CAPPluginCall) {
        let language = call.getString("language") ?? "ko-KR"
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else { call.reject("Speech recognition is not allowed", "denied"); return }
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                guard granted else { call.reject("Microphone is not allowed", "denied"); return }
                DispatchQueue.main.async { self.begin(call, language) }
            }
        }
    }

    private func begin(_ call: CAPPluginCall, _ language: String) {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)), recognizer.isAvailable else {
            call.reject("Speech recognition is not available", "unavailable"); return
        }
        finish()
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            request = req
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in req.append(buffer) }
            engine.prepare()
            try engine.start()
            task = recognizer.recognitionTask(with: req) { [weak self] result, error in
                guard let self = self else { return }
                if let result = result {
                    self.notifyListeners("partial", data: ["text": result.bestTranscription.formattedString, "final": result.isFinal])
                }
                if error != nil || (result?.isFinal ?? false) {
                    self.finish()
                    self.notifyListeners("end", data: [:])
                }
            }
            call.resolve()
        } catch {
            finish()
            call.reject("Could not start listening", "failed")
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        // ends the audio; the recognizer then sends its final text and 'end'
        if engine.isRunning { engine.stop(); engine.inputNode.removeTap(onBus: 0) }
        request?.endAudio()
        call.resolve()
    }

    private func finish() {
        if engine.isRunning { engine.stop(); engine.inputNode.removeTap(onBus: 0) }
        request?.endAudio()
        task?.cancel()
        task = nil
        request = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
