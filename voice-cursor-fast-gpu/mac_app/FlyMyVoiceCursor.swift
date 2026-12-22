import AppKit
import AVFoundation
import CoreGraphics
import ImageIO
import ScreenCaptureKit
import Speech
import UniformTypeIdentifiers

// MARK: - Config & Key Loader

let BACKEND_URL = ProcessInfo.processInfo.environment["FLYMY_BACKEND_URL"] ?? "https://backend.flymy.ai"
let DEFAULT_SERVER_NAME = ProcessInfo.processInfo.environment["FLYMY_MAC_CURSOR_SERVER_NAME"] ?? "denis8/voice-cursor-fast-gpu-vllm"
let DEFAULT_SERVER_ID = ProcessInfo.processInfo.environment["FLYMY_MAC_CURSOR_SERVER_ID"] ?? "f777e51c-56f9-4a14-b59f-4d1ae0188564"
let GPU_MODEL = "Qwen/Qwen3-VL-4B-Instruct"

func loadApiKey() -> String? {
    if let env = ProcessInfo.processInfo.environment["FLYMYAI_API_KEY"], !env.isEmpty {
        return env.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    for path in ["/Users/denti/Projects/.keys", "\(home)/.flymyai_key"] {
        if let txt = try? String(contentsOfFile: path, encoding: .utf8) {
            for line in txt.split(separator: "\n") {
                let s = line.trimmingCharacters(in: .whitespaces)
                if s.hasPrefix("FLYMYAI_API_KEY=") {
                    let val = String(s.dropFirst("FLYMYAI_API_KEY=".count))
                        .trimmingCharacters(in: CharacterSet(charactersIn: " \"'\r\n"))
                    if !val.isEmpty { return val }
                }
            }
        }
    }
    return nil
}

// MARK: - DSL Model & Parser

enum MacAction {
    case openApp(String)
    case click(Double, Double, String)
    case doubleClick(Double, Double, String)
    case rightClick(Double, Double, String)
    case move(Double, Double)
    case scroll(Double, Double, Int32)
    case typeText(String)
    case hotkey([String])
    case done
}

let APP_ALIASES: [String: String] = [
    "notes": "Notes", "note": "Notes", "заметки": "Notes", "заметку": "Notes", "блокнот": "Notes",
    "calculator": "Calculator", "calc": "Calculator", "калькулятор": "Calculator",
    "terminal": "Terminal", "терминал": "Terminal", "консоль": "Terminal",
    "safari": "Safari", "сафари": "Safari",
    "chrome": "Google Chrome", "google chrome": "Google Chrome", "хром": "Google Chrome", "браузер": "Google Chrome",
    "finder": "Finder", "файндер": "Finder",
    "telegram": "Telegram", "телеграм": "Telegram", "телега": "Telegram",
    "slack": "Slack", "слак": "Slack",
    "calendar": "Calendar", "календарь": "Calendar",
    "mail": "Mail", "почта": "Mail",
    "music": "Music", "музыка": "Music",
    "spotify": "Spotify", "спотифай": "Spotify",
    "settings": "System Settings", "настройки": "System Settings",
    "cursor": "Cursor", "vscode": "Visual Studio Code", "code": "Visual Studio Code",
    "facetime": "FaceTime", "фейстайм": "FaceTime"
]

func parseDslLine(_ raw: String) -> MacAction? {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while let first = s.first, "-*`> ".contains(first) { s.removeFirst() }
    s = s.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty { return nil }
    let up = s.uppercased()
    if up == "DONE" || up == "WAIT" { return .done }

    if up.hasPrefix("O ") {
        let appRaw = String(s.dropFirst(2)).trimmingCharacters(in: .whitespaces)
        let resolved = APP_ALIASES[appRaw.lowercased()] ?? appRaw
        return .openApp(resolved)
    }
    if up.hasPrefix("T ") {
        return .typeText(String(s.dropFirst(2)))
    }
    if up.hasPrefix("H ") || up.hasPrefix("K ") {
        let rest = String(s.dropFirst(2)).trimmingCharacters(in: .whitespaces)
        let parts = rest.split { $0 == "+" || $0 == " " }.map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !parts.isEmpty { return .hotkey(parts) }
    }
    let tokens = s.split(separator: " ").map(String.init)
    if tokens.count >= 3, let x = Double(tokens[1]), let y = Double(tokens[2]) {
        let xn = max(0.0, min(1.0, x / 1000.0))
        let yn = max(0.0, min(1.0, y / 1000.0))
        let lbl = tokens.count > 3 ? tokens[3...].joined(separator: " ") : ""
        switch tokens[0].uppercased() {
        case "C": return .click(xn, yn, lbl)
        case "D": return .doubleClick(xn, yn, lbl)
        case "R": return .rightClick(xn, yn, lbl)
        case "M": return .move(xn, yn)
        case "S":
            let dy = tokens.count >= 4 ? (Int32(tokens[3]) ?? -5) : -5
            return .scroll(xn, yn, dy)
        default: break
        }
    }
    return nil
}

// MARK: - CoreGraphics Real macOS Executor

final class MacExecutor {
    static let keycodes: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
        "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
        "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36,
        "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
        "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
        "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126
    ]

    static func screenBounds() -> CGRect {
        CGDisplayBounds(CGMainDisplayID())
    }

    static func currentMouse() -> CGPoint {
        CGEvent(source: nil)?.location ?? .zero
    }

    static func isAccessibilityTrusted(prompt: Bool = false) -> Bool {
        let key = "AXTrustedCheckOptionPrompt" as CFString
        let opts = [key: prompt] as CFDictionary
        return AXIsProcessTrustedWithOptions(opts)
    }

    static func frontmostAppName() -> String {
        NSWorkspace.shared.frontmostApplication?.localizedName ?? "unknown"
    }

    static func smoothMove(to target: CGPoint, steps: Int = 6) {
        let start = currentMouse()
        for i in 1...max(1, steps) {
            let t = Double(i) / Double(max(1, steps))
            let pt = CGPoint(x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t)
            if let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
                ev.post(tap: .cghidEventTap)
            }
            usleep(7_000)
        }
    }

    static func postHotkey(_ keys: [String]) {
        var flags = CGEventFlags()
        var mainCode: CGKeyCode?
        for raw in keys {
            switch raw.lowercased() {
            case "cmd", "command", "meta", "super": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "ctrl", "control": flags.insert(.maskControl)
            case "alt", "opt", "option": flags.insert(.maskAlternate)
            default:
                if let code = keycodes[raw.lowercased()] { mainCode = code }
            }
        }
        guard let code = mainCode else { return }
        if let d = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) {
            d.flags = flags
            d.post(tap: .cghidEventTap)
        }
        usleep(18_000)
        if let u = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            u.flags = flags
            u.post(tap: .cghidEventTap)
        }
    }

    static func typeUnicode(_ text: String) {
        for ch in text {
            var utf16 = Array(String(ch).utf16)
            if let d = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
                d.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
                d.post(tap: .cghidEventTap)
            }
            if let u = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
                u.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
                u.post(tap: .cghidEventTap)
            }
            usleep(4_500)
        }
    }

    static func execute(_ action: MacAction, flashRing: @escaping @Sendable (CGPoint) -> Void) -> String {
        let bounds = screenBounds()
        let cur = currentMouse()
        if cur.x <= 5 && cur.y <= 5 {
            return "ABORTED (kill-switch 0,0)"
        }
        switch action {
        case .done:
            return "DONE"
        case .openApp(let app):
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", app]
            try? p.run()
            p.waitUntilExit()
            usleep(350_000)
            return "open -a \(app)"
        case .click(let xn, let yn, _), .doubleClick(let xn, let yn, _), .rightClick(let xn, let yn, _):
            let pt = CGPoint(x: bounds.origin.x + xn * bounds.width, y: bounds.origin.y + yn * bounds.height)
            flashRing(pt)
            smoothMove(to: pt)
            let isRight: Bool
            let clicks: Int
            switch action {
            case .rightClick: isRight = true; clicks = 1
            case .doubleClick: isRight = false; clicks = 2
            default: isRight = false; clicks = 1
            }
            let downType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
            let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp
            let btn: CGMouseButton = isRight ? .right : .left
            for c in 1...clicks {
                if let d = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: btn) {
                    d.setIntegerValueField(.mouseEventClickState, value: Int64(c))
                    d.post(tap: .cghidEventTap)
                }
                usleep(20_000)
                if let u = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) {
                    u.setIntegerValueField(.mouseEventClickState, value: Int64(c))
                    u.post(tap: .cghidEventTap)
                }
                usleep(25_000)
            }
            return "\(isRight ? "rightClick" : (clicks == 2 ? "doubleClick" : "click"))(\(Int(pt.x)),\(Int(pt.y)))"
        case .move(let xn, let yn):
            let pt = CGPoint(x: bounds.origin.x + xn * bounds.width, y: bounds.origin.y + yn * bounds.height)
            smoothMove(to: pt)
            return "move(\(Int(pt.x)),\(Int(pt.y)))"
        case .scroll(let xn, let yn, let dy):
            let pt = CGPoint(x: bounds.origin.x + xn * bounds.width, y: bounds.origin.y + yn * bounds.height)
            smoothMove(to: pt, steps: 4)
            if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0) {
                ev.post(tap: .cghidEventTap)
            }
            return "scroll(\(dy))"
        case .typeText(let text):
            typeUnicode(text)
            return "type(\"\(text.prefix(28))\")"
        case .hotkey(let keys):
            postHotkey(keys)
            return "hotkey(\(keys.joined(separator: "+")))"
        }
    }
}

// MARK: - Native ScreenCaptureKit Fast JPEG Capture

func captureDesktopJpeg(maxDim: Int, excludingWindowID: CGWindowID?) async throws -> (dataUrl: String, bytes: Int, captureMs: Int) {
    let t0 = CFAbsoluteTimeGetCurrent()
    var cgImg: CGImage?

    // Primary: native in-memory ScreenCaptureKit (excludes our floating HUD window!)
    if let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
       let display = content.displays.first {
        let excluded = content.windows.filter { excludingWindowID != nil && $0.windowID == excludingWindowID! }
        let filter = SCContentFilter(display: display, excludingWindows: excluded)
        let cfg = SCStreamConfiguration()
        let scale = min(1.0, Double(maxDim) / Double(max(display.width, display.height)))
        cfg.width = max(320, Int((Double(display.width) * scale).rounded()))
        cfg.height = max(200, Int((Double(display.height) * scale).rounded()))
        cfg.showsCursor = true
        cfg.capturesAudio = false
        cgImg = try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
    }

    if let img = cgImg {
        let data = NSMutableData()
        if let dest = CGImageDestinationCreateWithData(data as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) {
            let opts: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.68]
            CGImageDestinationAddImage(dest, img, opts as CFDictionary)
            if CGImageDestinationFinalize(dest) {
                let raw = data as Data
                let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
                return ("data:image/jpeg;base64,\(raw.base64EncodedString())", raw.count, ms)
            }
        }
    }

    // Fallback: native screencapture + ImageIO resize (zero sips overhead)
    let tmp = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("fmy_cap_\(UUID().uuidString).jpg")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-m", "-x", "-t", "jpg", tmp.path]
    try p.run()
    p.waitUntilExit()
    guard let src = CGImageSourceCreateWithURL(tmp as CFURL, nil) else {
        throw NSError(domain: "FlyMyVoiceCursor", code: 1, userInfo: [NSLocalizedDescriptionKey: "Screen Recording permission required in System Settings"])
    }
    let thumbOpts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: maxDim,
        kCGImageSourceCreateThumbnailWithTransform: true
    ]
    guard let scaled = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) else {
        let raw = try Data(contentsOf: tmp)
        let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
        return ("data:image/jpeg;base64,\(raw.base64EncodedString())", raw.count, ms)
    }
    let out = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else {
        throw NSError(domain: "FlyMyVoiceCursor", code: 2, userInfo: [NSLocalizedDescriptionKey: "JPEG encode failed"])
    }
    CGImageDestinationAddImage(dest, scaled, [kCGImageDestinationLossyCompressionQuality: 0.68] as CFDictionary)
    CGImageDestinationFinalize(dest)
    let raw = out as Data
    let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
    return ("data:image/jpeg;base64,\(raw.base64EncodedString())", raw.count, ms)
}

// MARK: - FlyMy.AI Direct GPU SSE Client

let MAC_SYSTEM_PROMPT = """
You are an ultra-fast, accurate REAL macOS desktop controller running on Qwen3-VL-4B (understands Russian and English).
You see the user's real Mac screen (HD screenshot). Coordinates are normalized 0..1000 (x=0 left..1000 right, y=0 top..1000 bottom).
Output ONLY 1-4 raw DSL action lines (no markdown, no explanations):
O <App>           - launch/focus macOS app (Notes, Calculator, Terminal, Safari, Google Chrome, Finder, Telegram, Slack, System Settings, Cursor)
C <x> <y>         - left-click visual target at 0..1000
D <x> <y>         - double-click at 0..1000
R <x> <y>         - right-click at 0..1000
T <text>          - type exact Russian or English text
H <keys>          - press hotkey (e.g. H cmd+w, H cmd+t, H cmd+n, H cmd+l, H cmd+space, H enter, H escape)
S <x> <y> <dy>    - scroll at (x,y) by dy lines (negative=down, positive=up)
DONE              - task complete

Examples:
- "Открой заметки и напиши Привет" ->
O Notes
H cmd+n
T Привет
- "Закрой текущее окно" ->
H cmd+w
- "Открой новую вкладку в хроме и напиши flymy.ai" ->
O Google Chrome
H cmd+t
T https://flymy.ai
H enter
- "Кликни на иконку поиска" ->
C 880 18
"""

actor FlyMyGpuClient {
    let apiKey: String
    private(set) var serverId: String = DEFAULT_SERVER_ID
    private var relayUrl: String?
    private var relayHeaders: [String: String] = [:]
    private var relayExp: Date = .distantPast
    private let session: URLSession

    init(apiKey: String) {
        self.apiKey = apiKey
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 45
        cfg.httpMaximumConnectionsPerHost = 4
        self.session = URLSession(configuration: cfg)
    }

    func warmUp() async throws -> String {
        if let found = try? await discoverRunningGpu() {
            serverId = found
        }
        _ = try await ensureRelay(force: true)
        return serverId
    }

    private func discoverRunningGpu() async throws -> String? {
        var req = URLRequest(url: URL(string: "\(BACKEND_URL)/api/v1/agents/compute/servers/")!)
        req.setValue(apiKey, forHTTPHeaderField: "X-API-KEY")
        let (data, _) = try await session.data(for: req)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = obj["results"] as? [[String: Any]] else { return nil }
        if let exact = rows.first(where: { ($0["status"] as? String) == "running" && ($0["name"] as? String) == DEFAULT_SERVER_NAME }),
           let id = exact["id"] as? String {
            return id
        }
        if let anyGpu = rows.first(where: { ($0["status"] as? String) == "running" && ($0["kind"] as? String) == "gpu" }),
           let id = anyGpu["id"] as? String {
            return id
        }
        return nil
    }

    private func ensureRelay(force: Bool = false) async throws -> (String, [String: String]) {
        if !force, let url = relayUrl, Date() < relayExp {
            return (url, relayHeaders)
        }
        var req = URLRequest(url: URL(string: "\(BACKEND_URL)/api/v1/agents/compute/servers/\(serverId)/connect/")!)
        req.httpMethod = "POST"
        req.httpBody = Data("{}".utf8)
        req.setValue(apiKey, forHTTPHeaderField: "X-API-KEY")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let url = (obj["url"] as? String)?.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
              !url.isEmpty else {
            let txt = String(data: data, encoding: .utf8) ?? ""
            throw NSError(domain: "FlyMyGPU", code: 1, userInfo: [NSLocalizedDescriptionKey: "GPU offline or unreachable: \(txt.prefix(120))"])
        }
        var hdrs: [String: String] = ["Content-Type": "application/json", "Accept": "text/event-stream"]
        if let extra = obj["headers"] as? [String: String] {
            for (k, v) in extra { hdrs[k] = v }
        }
        if let tok = obj["token"] as? String, !tok.isEmpty, hdrs["Authorization"] == nil {
            hdrs["Authorization"] = "Bearer \(tok)"
        }
        relayUrl = url
        relayHeaders = hdrs
        relayExp = Date().addingTimeInterval(180)
        return (url, hdrs)
    }

    func streamCommand(
        imageDataUrl: String,
        command: String,
        screenSize: CGSize,
        frontApp: String,
        onLine: @escaping @Sendable (MacAction) -> Void
    ) async throws -> (raw: String, ttftMs: Int, totalMs: Int) {
        let bodyObj: [String: Any] = [
            "model": GPU_MODEL,
            "stream": true,
            "temperature": 0.0,
            "max_tokens": 96,
            "messages": [
                ["role": "system", "content": MAC_SYSTEM_PROMPT],
                [
                    "role": "user",
                    "content": [
                        [
                            "type": "text",
                            "text": "Cmd: \(command)\nScreen: \(Int(screenSize.width))x\(Int(screenSize.height)) | Active app: \(frontApp)\nOutput 1-4 raw DSL lines."
                        ],
                        ["type": "image_url", "image_url": ["url": imageDataUrl]]
                    ]
                ]
            ]
        ]
        let bodyData = try JSONSerialization.data(withJSONObject: bodyObj)

        var lastErr: Error?
        for attempt in 0..<2 {
            do {
                let (url, hdrs) = try await ensureRelay(force: attempt == 1)
                var req = URLRequest(url: URL(string: "\(url)/v1/chat/completions")!)
                req.httpMethod = "POST"
                req.httpBody = bodyData
                for (k, v) in hdrs { req.setValue(v, forHTTPHeaderField: k) }

                let t0 = CFAbsoluteTimeGetCurrent()
                let (bytes, resp) = try await session.bytes(for: req)
                guard let http = resp as? HTTPURLResponse else {
                    throw NSError(domain: "FlyMyGPU", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid HTTP response"])
                }
                if http.statusCode != 200 {
                    if attempt == 0 && [401, 403, 502, 503].contains(http.statusCode) {
                        relayUrl = nil
                        continue
                    }
                    throw NSError(domain: "FlyMyGPU", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "GPU HTTP \(http.statusCode)"])
                }

                var fullText = ""
                var emittedCount = 0
                var ttftMs = 0
                for try await line in bytes.lines {
                    let s = line.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard s.hasPrefix("data:") else { continue }
                    let d = String(s.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                    if d.isEmpty || d == "[DONE]" { continue }
                    if let jData = d.data(using: .utf8),
                       let ev = try? JSONSerialization.jsonObject(with: jData) as? [String: Any],
                       let choices = ev["choices"] as? [[String: Any]],
                       let delta = (choices.first?["delta"] as? [String: Any])?["content"] as? String,
                       !delta.isEmpty {
                        if ttftMs == 0 {
                            ttftMs = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
                        }
                        fullText += delta
                        let lines = fullText.components(separatedBy: "\n")
                        while emittedCount < lines.count - 1 {
                            let ready = lines[emittedCount].trimmingCharacters(in: .whitespaces)
                            emittedCount += 1
                            if let act = parseDslLine(ready) {
                                onLine(act)
                            }
                        }
                    }
                }
                let lines = fullText.components(separatedBy: "\n")
                while emittedCount < lines.count {
                    let tail = lines[emittedCount].trimmingCharacters(in: .whitespaces)
                    emittedCount += 1
                    if let act = parseDslLine(tail) {
                        onLine(act)
                    }
                }
                let totalMs = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
                return (fullText.trimmingCharacters(in: .whitespacesAndNewlines), ttftMs == 0 ? totalMs : ttftMs, totalMs)
            } catch {
                lastErr = error
                relayUrl = nil
            }
        }
        throw lastErr ?? NSError(domain: "FlyMyGPU", code: 3, userInfo: [NSLocalizedDescriptionKey: "GPU SSE failed"])
    }
}

// MARK: - Native On-Device Speech Recognizer (Push-To-Talk)

@MainActor
final class NativeSpeechController {
    private var recognizer: SFSpeechRecognizer?
    private let audioEngine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private(set) var isListening = false
    private(set) var latestTranscript = ""
    var localeId: String = "ru-RU"
    var onPartial: ((String) -> Void)?
    var onError: ((String) -> Void)?

    func requestPermissions(completion: @escaping @Sendable (Bool, String) -> Void) {
        SFSpeechRecognizer.requestAuthorization { auth in
            if auth != .authorized {
                completion(false, "Speech Recognition permission denied (enable in System Settings)")
                return
            }
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                if !granted {
                    completion(false, "Microphone permission denied (enable in System Settings)")
                } else {
                    completion(true, "OK")
                }
            }
        }
    }

    func start() {
        stopAudioOnly()
        latestTranscript = ""
        recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId))
        guard let recognizer, recognizer.isAvailable else {
            onError?("Speech recognizer unavailable for \(localeId)")
            return
        }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition {
            req.requiresOnDeviceRecognition = true
        }
        request = req

        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak req] buffer, _ in
            req?.append(buffer)
        }
        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            onError?("Mic start failed: \(error.localizedDescription)")
            return
        }
        isListening = true
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if let res = result {
                    let txt = res.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !txt.isEmpty {
                        self.latestTranscript = txt
                        self.onPartial?(txt)
                    }
                }
                if let err = error, self.isListening {
                    let msg = err.localizedDescription
                    if !msg.lowercased().contains("canceled") && !msg.lowercased().contains("no speech") {
                        self.onError?(msg)
                    }
                }
            }
        }
    }

    func finishAndGetTranscript(completion: @escaping @MainActor (String) -> Void) {
        let immediate = latestTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        request?.endAudio()
        if audioEngine.isRunning {
            audioEngine.stop()
            audioEngine.inputNode.removeTap(onBus: 0)
        }
        isListening = false
        if !immediate.isEmpty {
            task?.cancel()
            task = nil
            request = nil
            completion(immediate)
            return
        }
        // Brief 280ms grace window if user released before the very first partial frame arrived
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.28) { [weak self] in
            guard let self else { return }
            let late = self.latestTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
            self.task?.cancel()
            self.task = nil
            self.request = nil
            completion(late)
        }
    }

    func stopAudioOnly() {
        isListening = false
        if audioEngine.isRunning {
            audioEngine.stop()
            audioEngine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        request = nil
        task?.cancel()
        task = nil
    }
}

// MARK: - Visual Target Ring Overlay

@MainActor
final class ClickRingOverlay {
    private var win: NSWindow?

    func flash(at cgPoint: CGPoint) {
        guard let screen = NSScreen.main else { return }
        let size: CGFloat = 54
        // Convert CG top-left coordinates to Cocoa bottom-left coordinates
        let cocoaY = screen.frame.height - cgPoint.y
        let rect = NSRect(x: cgPoint.x - size / 2, y: cocoaY - size / 2, width: size, height: size)

        let w = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
        w.isOpaque = false
        w.backgroundColor = .clear
        w.level = .screenSaver
        w.ignoresMouseEvents = true
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        let view = NSView(frame: NSRect(x: 0, y: 0, width: size, height: size))
        view.wantsLayer = true
        view.layer?.cornerRadius = size / 2
        view.layer?.borderWidth = 3.5
        view.layer?.borderColor = NSColor(calibratedRed: 0.13, green: 0.85, blue: 0.45, alpha: 0.95).cgColor
        view.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.85, blue: 0.45, alpha: 0.22).cgColor
        w.contentView = view
        w.orderFrontRegardless()
        win = w

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak w] in
            w?.orderOut(nil)
        }
    }
}

// MARK: - Press-and-Hold PTT Button

final class HoldButton: NSButton {
    var onPressDown: (() -> Void)?
    var onPressUp: (() -> Void)?

    override func mouseDown(with event: NSEvent) {
        onPressDown?()
        // Track until mouseUp so release ALWAYS fires even if cursor leaves button
        while true {
            guard let next = window?.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) else { break }
            if next.type == .leftMouseUp { break }
        }
        onPressUp?()
    }
}

// MARK: - Floating Always-On-Top Native HUD Controller

@MainActor
final class VoiceCursorAppDelegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    private var panel: NSPanel!
    private var statusDot: NSView!
    private var pttBtn: HoldButton!
    private var inputField: NSTextField!
    private var langBtn: NSButton!
    private var resPopup: NSPopUpButton!
    private var statusLabel: NSTextField!

    private var gpuClient: FlyMyGpuClient!
    private let speech = NativeSpeechController()
    private let ringOverlay = ClickRingOverlay()

    private var busy = false
    private var hotkeyHeld = false
    private var maxDim = 1440
    private var globalMonitor: Any?
    private var localMonitor: Any?
    private var flagsMonitor: Any?
    private var localFlagsMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)

        guard let apiKey = loadApiKey() else {
            let alert = NSAlert()
            alert.messageText = "FLYMYAI_API_KEY not found"
            alert.informativeText = "Set FLYMYAI_API_KEY in /Users/denti/Projects/.keys or ~/.flymyai_key"
            alert.runModal()
            NSApp.terminate(nil)
            return
        }
        gpuClient = FlyMyGpuClient(apiKey: apiKey)

        buildFloatingPanel()
        setupSpeechCallbacks()
        setupGlobalOptionSpacePTT()

        // Check Accessibility permission gently on launch
        _ = MacExecutor.isAccessibilityTrusted(prompt: false)

        // Pre-warm GPU relay in background
        Task {
            do {
                let sid = try await gpuClient.warmUp()
                setDotColor(.systemGreen)
                setStatus("GPU LIVE (\(sid.prefix(8))) · Hold ⌥Space or green button to speak")
            } catch {
                setDotColor(.systemOrange)
                setStatus("GPU offline: \(error.localizedDescription)")
            }
        }
    }

    private func buildFloatingPanel() {
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = 760
        let height: CGFloat = 78
        let rect = NSRect(
            x: screen.midX - width / 2,
            y: screen.maxY - height - 14,
            width: width,
            height: height
        )

        panel = NSPanel(
            contentRect: rect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isMovableByWindowBackground = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        let root = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        root.material = .hudWindow
        root.blendingMode = .behindWindow
        root.state = .active
        root.wantsLayer = true
        root.layer?.cornerRadius = 18
        root.layer?.borderWidth = 1.2
        root.layer?.borderColor = NSColor(calibratedRed: 0.16, green: 0.85, blue: 0.48, alpha: 0.45).cgColor
        panel.contentView = root

        // Top Row
        statusDot = NSView(frame: NSRect(x: 14, y: 46, width: 10, height: 10))
        statusDot.wantsLayer = true
        statusDot.layer?.cornerRadius = 5
        statusDot.layer?.backgroundColor = NSColor.systemYellow.cgColor
        root.addSubview(statusDot)

        pttBtn = HoldButton(frame: NSRect(x: 32, y: 36, width: 162, height: 30))
        pttBtn.title = "Hold to Speak (⌥Space)"
        pttBtn.bezelStyle = .rounded
        pttBtn.isBordered = false
        pttBtn.wantsLayer = true
        pttBtn.layer?.cornerRadius = 9
        pttBtn.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.77, blue: 0.37, alpha: 1.0).cgColor
        pttBtn.contentTintColor = .black
        pttBtn.font = .boldSystemFont(ofSize: 12)
        pttBtn.onPressDown = { [weak self] in self?.beginVoice() }
        pttBtn.onPressUp = { [weak self] in self?.endVoiceAndFire() }
        root.addSubview(pttBtn)

        inputField = NSTextField(frame: NSRect(x: 202, y: 38, width: 356, height: 26))
        inputField.placeholderString = "Скажи (⌥Space) или напиши команду и жми Enter..."
        inputField.isBezeled = false
        inputField.drawsBackground = true
        inputField.backgroundColor = NSColor(white: 0.05, alpha: 0.65)
        inputField.textColor = .white
        inputField.font = .systemFont(ofSize: 12.5)
        inputField.wantsLayer = true
        inputField.layer?.cornerRadius = 8
        inputField.focusRingType = .none
        inputField.delegate = self
        root.addSubview(inputField)

        langBtn = NSButton(title: "RU", target: self, action: #selector(toggleLang))
        langBtn.frame = NSRect(x: 566, y: 37, width: 42, height: 28)
        langBtn.bezelStyle = .rounded
        langBtn.font = .boldSystemFont(ofSize: 11.5)
        root.addSubview(langBtn)

        resPopup = NSPopUpButton(frame: NSRect(x: 612, y: 37, width: 102, height: 28), pullsDown: false)
        resPopup.addItems(withTitles: ["1024px", "1440px HD", "1710px Native"])
        resPopup.selectItem(at: 1)
        resPopup.font = .systemFont(ofSize: 11)
        resPopup.target = self
        resPopup.action = #selector(changeResolution)
        root.addSubview(resPopup)

        let quitBtn = NSButton(title: "✕", target: self, action: #selector(quitApp))
        quitBtn.frame = NSRect(x: 720, y: 37, width: 28, height: 28)
        quitBtn.bezelStyle = .rounded
        quitBtn.font = .boldSystemFont(ofSize: 12)
        root.addSubview(quitBtn)

        // Bottom status strip
        statusLabel = NSTextField(labelWithString: "Connecting to FlyMy.AI RTX 6000 Ada GPU...")
        statusLabel.frame = NSRect(x: 16, y: 10, width: width - 32, height: 18)
        statusLabel.font = .monospacedSystemFont(ofSize: 11, weight: .medium)
        statusLabel.textColor = NSColor(white: 0.85, alpha: 0.92)
        statusLabel.lineBreakMode = .byTruncatingTail
        root.addSubview(statusLabel)

        panel.orderFrontRegardless()
    }

    private func setupSpeechCallbacks() {
        speech.onPartial = { [weak self] txt in
            guard let self else { return }
            self.inputField.stringValue = txt
            self.setStatus("🎤 \(txt)")
        }
        speech.onError = { [weak self] msg in
            guard let self else { return }
            self.setStatus("Mic: \(msg)")
        }
    }

    private func setupGlobalOptionSpacePTT() {
        // Global Option+Space press & release works from ANY macOS app!
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .keyUp]) { [weak self] ev in
            Task { @MainActor [weak self] in self?.handleHotkeyEvent(ev) }
        }
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { [weak self] ev in
            if ev.keyCode == 49 && ev.modifierFlags.contains(.option) {
                Task { @MainActor [weak self] in self?.handleHotkeyEvent(ev) }
                return nil
            }
            return ev
        }
        flagsMonitor = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { [weak self] ev in
            Task { @MainActor [weak self] in
                guard let self, self.hotkeyHeld else { return }
                if !ev.modifierFlags.contains(.option) {
                    self.hotkeyHeld = false
                    self.endVoiceAndFire()
                }
            }
        }
        localFlagsMonitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] ev in
            Task { @MainActor [weak self] in
                guard let self, self.hotkeyHeld else { return }
                if !ev.modifierFlags.contains(.option) {
                    self.hotkeyHeld = false
                    self.endVoiceAndFire()
                }
            }
            return ev
        }
    }

    private func handleHotkeyEvent(_ ev: NSEvent) {
        if ev.keyCode != 49 { return } // Spacebar
        if ev.type == .keyDown && ev.modifierFlags.contains(.option) && !ev.isARepeat && !hotkeyHeld {
            hotkeyHeld = true
            beginVoice()
        } else if ev.type == .keyUp && hotkeyHeld {
            hotkeyHeld = false
            endVoiceAndFire()
        }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            let cmd = inputField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cmd.isEmpty {
                panel.resignKey()
                fireCommand(cmd)
            }
            return true
        }
        return false
    }

    @objc private func toggleLang() {
        if speech.localeId == "ru-RU" {
            speech.localeId = "en-US"
            langBtn.title = "EN"
        } else {
            speech.localeId = "ru-RU"
            langBtn.title = "RU"
        }
        setStatus("Voice language: \(speech.localeId)")
    }

    @objc private func changeResolution() {
        switch resPopup.indexOfSelectedItem {
        case 0: maxDim = 1024
        case 2: maxDim = 1710
        default: maxDim = 1440
        }
        setStatus("Capture resolution set to \(maxDim)px")
    }

    @objc private func quitApp() {
        speech.stopAudioOnly()
        NSApp.terminate(nil)
    }

    private func setDotColor(_ color: NSColor) {
        statusDot.layer?.backgroundColor = color.cgColor
    }

    private func setStatus(_ text: String) {
        statusLabel.stringValue = text
    }

    private func beginVoice() {
        if busy || speech.isListening { return }
        speech.requestPermissions { [weak self] ok, msg in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if !ok {
                    self.setDotColor(.systemOrange)
                    self.setStatus(msg)
                    return
                }
                self.setDotColor(.systemRed)
                self.pttBtn.layer?.backgroundColor = NSColor.systemRed.cgColor
                self.pttBtn.contentTintColor = .white
                self.pttBtn.title = "Listening... Release!"
                self.setStatus("🎤 Listening (\(self.speech.localeId)) - release to fire!")
                self.speech.start()
            }
        }
    }

    private func endVoiceAndFire() {
        guard speech.isListening else { return }
        pttBtn.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.77, blue: 0.37, alpha: 1.0).cgColor
        pttBtn.contentTintColor = .black
        pttBtn.title = "Hold to Speak (⌥Space)"
        speech.finishAndGetTranscript { [weak self] transcript in
            guard let self else { return }
            if transcript.isEmpty {
                self.setDotColor(.systemGreen)
                self.setStatus("No speech heard - hold ⌥Space a bit longer and speak")
                return
            }
            self.inputField.stringValue = transcript
            self.fireCommand(transcript)
        }
    }

    private func fireCommand(_ command: String) {
        if busy { return }
        busy = true
        setDotColor(.systemCyan)
        setStatus("📸 Capturing \(maxDim)px screen + streaming RTX 6000 Ada...")
        let targetDim = maxDim
        let ownWindowId = CGWindowID(panel.windowNumber)

        Task {
            defer {
                Task { @MainActor in self.busy = false }
            }
            do {
                let cap = try await captureDesktopJpeg(maxDim: targetDim, excludingWindowID: ownWindowId)
                let bounds = MacExecutor.screenBounds()
                let frontApp = MacExecutor.frontmostAppName()

                let execQueue = DispatchQueue(label: "ai.flymy.mac-exec")
                let ring = self.ringOverlay
                var executedSteps: [String] = []
                let stepsLock = NSLock()

                let res = try await gpuClient.streamCommand(
                    imageDataUrl: cap.dataUrl,
                    command: command,
                    screenSize: bounds.size,
                    frontApp: frontApp,
                    onLine: { action in
                        execQueue.async {
                            let detail = MacExecutor.execute(action) { pt in
                                Task { @MainActor in ring.flash(at: pt) }
                            }
                            stepsLock.lock()
                            executedSteps.append(detail)
                            stepsLock.unlock()
                        }
                    }
                )
                // Wait for queued CoreGraphics actions to finish
                await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                    execQueue.async { cont.resume() }
                }
                let dslFlat = res.raw.replacingOccurrences(of: "\n", with: " · ")
                setDotColor(.systemGreen)
                setStatus("✓ TTFT \(res.ttftMs)ms · GPU \(res.totalMs)ms · Cap \(cap.captureMs)ms (\(cap.bytes/1024)KB@\(targetDim)px) | \(dslFlat)")
            } catch {
                setDotColor(.systemRed)
                setStatus("Error: \(error.localizedDescription)")
            }
        }
    }
}

// MARK: - Main Entrypoint

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = VoiceCursorAppDelegate()
    app.delegate = delegate
    app.run()
}
