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
    case waitMs(Int)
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
    if up == "DONE" { return .done }

    if up.hasPrefix("W ") || up.hasPrefix("WAIT ") {
        let rest = s.split(separator: " ").dropFirst().first.flatMap { Int($0) } ?? 500
        return .waitMs(max(100, min(3000, rest)))
    }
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
            usleep(6_000)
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
        usleep(80_000)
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
            usleep(4_000)
        }
        usleep(60_000)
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
        case .waitMs(let ms):
            usleep(UInt32(ms) * 1000)
            return "wait(\(ms)ms)"
        case .openApp(let app):
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", app]
            try? p.run()
            p.waitUntilExit()
            usleep(450_000)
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
            usleep(90_000)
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
            usleep(80_000)
            return "scroll(\(dy))"
        case .typeText(let text):
            typeUnicode(text)
            return "type(\"\(text.prefix(32))\")"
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

    let tmp = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("fmy_cap_\(UUID().uuidString).jpg")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-m", "-x", "-t", "jpg", tmp.path]
    try p.run()
    p.waitUntilExit()
    guard let src = CGImageSourceCreateWithURL(tmp as CFURL, nil) else {
        throw NSError(domain: "FlyMyVoiceCursor", code: 1, userInfo: [NSLocalizedDescriptionKey: "Grant Screen Recording permission in System Settings"])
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

// MARK: - FlyMy.AI Direct GPU SSE Client (Multi-Step Chain Aware)

let MAC_SYSTEM_PROMPT = """
You are an ultra-fast, accurate REAL macOS multi-step desktop agent running on Qwen3-VL-4B (understands Russian and English).
You see the user's real Mac screen (HD screenshot) plus any steps already completed. Coordinates are normalized 0..1000 (x=0 left..1000 right, y=0 top..1000 bottom).

Output ONLY raw DSL action lines (no markdown, no explanations):
O <App>           - launch/focus macOS app (Notes, Calculator, Terminal, Safari, Google Chrome, Finder, Telegram, Slack, System Settings, Cursor)
C <x> <y>         - left-click visual target at 0..1000
D <x> <y>         - double-click at 0..1000
R <x> <y>         - right-click at 0..1000
T <text>          - type exact Russian or English text
H <keys>          - press hotkey (e.g. H cmd+n, H cmd+t, H cmd+w, H cmd+l, H cmd+space, H enter, H escape)
S <x> <y> <dy>    - scroll at (x,y) by dy lines (negative=down, positive=up)
W <ms>            - brief pause in ms (e.g. W 400)
DONE              - emit DONE on the last line ONLY when the ENTIRE user request is finished!

Multi-step chain rules:
1. If all actions can run immediately in one sequence (like open Notes + Cmd+N + type text, or open Chrome + Cmd+T + type URL + Enter), emit ALL of them followed by DONE.
2. If later steps depend on seeing a NEW screen/page first (like "open Chrome, search X, then click the first result" or "open Telegram, find Alex, send hello"), emit ONLY the actions up to the screen change and DO NOT emit DONE - you will automatically receive a fresh screenshot for the next step!
3. Check "Already done" so you never repeat completed steps. Once the entire goal is achieved on screen, emit DONE.

Examples:
- "Открой заметки и напиши Привет с мака" ->
O Notes
H cmd+n
T Привет с мака
DONE

- "Открой хром, зайди на flymy.ai и нажми Pricing" (Step 1, Chrome not on flymy.ai yet) ->
O Google Chrome
H cmd+t
T https://flymy.ai
H enter

- (Step 2, screenshot now shows flymy.ai with Pricing at 612,48) ->
C 612 48
DONE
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

    func streamStep(
        imageDataUrl: String,
        goal: String,
        stepNum: Int,
        history: [String],
        screenSize: CGSize,
        frontApp: String,
        onLine: @escaping @Sendable (MacAction) -> Void
    ) async throws -> (raw: String, ttftMs: Int, totalMs: Int, sawDone: Bool, actionCount: Int) {
        let histBlock = history.isEmpty ? "none" : history.joined(separator: " -> ")
        let userText = """
        Goal: \(goal)
        Step: \(stepNum) | Screen: \(Int(screenSize.width))x\(Int(screenSize.height)) | Active app: \(frontApp)
        Already done: \(histBlock)
        Output raw DSL lines for the immediate next actions (end with DONE if the entire goal is complete).
        """
        let bodyObj: [String: Any] = [
            "model": GPU_MODEL,
            "stream": true,
            "temperature": 0.0,
            "max_tokens": 110,
            "messages": [
                ["role": "system", "content": MAC_SYSTEM_PROMPT],
                [
                    "role": "user",
                    "content": [
                        ["type": "text", "text": userText],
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
                var sawDone = false
                var actionCount = 0

                func emit(_ line: String) {
                    guard let act = parseDslLine(line) else { return }
                    if case .done = act {
                        sawDone = true
                    } else {
                        actionCount += 1
                        onLine(act)
                    }
                }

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
                            emit(ready)
                        }
                    }
                }
                let lines = fullText.components(separatedBy: "\n")
                while emittedCount < lines.count {
                    let tail = lines[emittedCount].trimmingCharacters(in: .whitespaces)
                    emittedCount += 1
                    emit(tail)
                }
                let totalMs = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
                return (fullText.trimmingCharacters(in: .whitespacesAndNewlines), ttftMs == 0 ? totalMs : ttftMs, totalMs, sawDone, actionCount)
            } catch {
                lastErr = error
                relayUrl = nil
            }
        }
        throw lastErr ?? NSError(domain: "FlyMyGPU", code: 3, userInfo: [NSLocalizedDescriptionKey: "GPU SSE failed"])
    }
}

// MARK: - Native Speech Recognizer (RU + EN Hybrid, Zero Hang)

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
                completion(false, "Allow Speech Recognition in System Settings -> Privacy")
                return
            }
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                if !granted {
                    completion(false, "Allow Microphone in System Settings -> Privacy")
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
        // Use hybrid recognition so RU + EN always work even if offline Siri model isn't downloaded
        req.requiresOnDeviceRecognition = false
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
            // Brief 120ms flush for trailing word, then fire immediately
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
                guard let self else { return }
                let best = self.latestTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
                self.task?.cancel()
                self.task = nil
                self.request = nil
                completion(best.isEmpty ? immediate : best)
            }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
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
        let size: CGFloat = 56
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
        view.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.85, blue: 0.45, alpha: 0.24).cgColor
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
        while true {
            guard let next = window?.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) else { break }
            if next.type == .leftMouseUp { break }
        }
        onPressUp?()
    }
}

// MARK: - Conflict-Free Global Push-To-Talk Hotkey Options

enum PttHotkey: Int {
    case rightOption = 0   // Right ⌥ (keyCode 61) - 100% free on MacBooks!
    case rightCommand = 1  // Right ⌘ (keyCode 54)
    case fnKey = 2         // Fn / 🌐 (keyCode 63)

    var label: String {
        switch self {
        case .rightOption: return "Right ⌥"
        case .rightCommand: return "Right ⌘"
        case .fnKey: return "Fn 🌐"
        }
    }

    var keyCode: UInt16 {
        switch self {
        case .rightOption: return 61
        case .rightCommand: return 54
        case .fnKey: return 63
        }
    }

    func isFlagDown(_ flags: NSEvent.ModifierFlags) -> Bool {
        switch self {
        case .rightOption: return flags.contains(.option)
        case .rightCommand: return flags.contains(.command)
        case .fnKey: return flags.contains(.function)
        }
    }
}

// MARK: - Floating Always-On-Top Native HUD Controller

@MainActor
final class VoiceCursorAppDelegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    private var panel: NSPanel!
    private var statusDot: NSView!
    private var pttBtn: HoldButton!
    private var stopBtn: NSButton!
    private var inputField: NSTextField!
    private var langBtn: NSButton!
    private var hotkeyPopup: NSPopUpButton!
    private var resPopup: NSPopUpButton!
    private var permBtn: NSButton!
    private var statusLabel: NSTextField!

    private var gpuClient: FlyMyGpuClient!
    private let speech = NativeSpeechController()
    private let ringOverlay = ClickRingOverlay()

    private var busy = false
    private var cancelRequested = false
    private var hotkey: PttHotkey = .rightOption
    private var hotkeyHeld = false
    private var hotkeyPressedAt: CFAbsoluteTime = 0
    private var hotkeyCancelledByCombo = false
    private var maxDim = 1440

    private var monitors: [Any] = []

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
        setupGlobalHoldHotkey()
        refreshPermissionsUi()

        // Re-check Accessibility every 3s until granted
        Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refreshPermissionsUi() }
        }

        // Pre-warm GPU relay in background
        Task {
            do {
                let sid = try await gpuClient.warmUp()
                setDotColor(.systemGreen)
                setStatus("GPU LIVE (\(sid.prefix(8))) · Hold \(hotkey.label) anywhere to dictate (multi-step chains ready!)")
            } catch {
                setDotColor(.systemOrange)
                setStatus("GPU offline: \(error.localizedDescription)")
            }
        }
    }

    private func buildFloatingPanel() {
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = 860
        let height: CGFloat = 82
        let rect = NSRect(
            x: screen.midX - width / 2,
            y: screen.maxY - height - 12,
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
        root.layer?.borderColor = NSColor(calibratedRed: 0.16, green: 0.85, blue: 0.48, alpha: 0.48).cgColor
        panel.contentView = root

        statusDot = NSView(frame: NSRect(x: 14, y: 50, width: 10, height: 10))
        statusDot.wantsLayer = true
        statusDot.layer?.cornerRadius = 5
        statusDot.layer?.backgroundColor = NSColor.systemYellow.cgColor
        root.addSubview(statusDot)

        pttBtn = HoldButton(frame: NSRect(x: 32, y: 40, width: 158, height: 30))
        pttBtn.title = "Hold \(hotkey.label) to Speak"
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

        stopBtn = NSButton(title: "■ Stop", target: self, action: #selector(cancelChain))
        stopBtn.frame = NSRect(x: 32, y: 40, width: 158, height: 30)
        stopBtn.bezelStyle = .rounded
        stopBtn.isBordered = false
        stopBtn.wantsLayer = true
        stopBtn.layer?.cornerRadius = 9
        stopBtn.layer?.backgroundColor = NSColor.systemRed.cgColor
        stopBtn.contentTintColor = .white
        stopBtn.font = .boldSystemFont(ofSize: 12)
        stopBtn.isHidden = true
        root.addSubview(stopBtn)

        inputField = NSTextField(frame: NSRect(x: 198, y: 42, width: 344, height: 26))
        inputField.placeholderString = "Зажми Right ⌥ и диктуй цепочку, или введи + Enter..."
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
        langBtn.frame = NSRect(x: 548, y: 41, width: 38, height: 28)
        langBtn.bezelStyle = .rounded
        langBtn.font = .boldSystemFont(ofSize: 11.5)
        root.addSubview(langBtn)

        hotkeyPopup = NSPopUpButton(frame: NSRect(x: 590, y: 41, width: 92, height: 28), pullsDown: false)
        hotkeyPopup.addItems(withTitles: ["Right ⌥", "Right ⌘", "Fn 🌐"])
        hotkeyPopup.selectItem(at: 0)
        hotkeyPopup.font = .systemFont(ofSize: 11)
        hotkeyPopup.target = self
        hotkeyPopup.action = #selector(changeHotkey)
        root.addSubview(hotkeyPopup)

        resPopup = NSPopUpButton(frame: NSRect(x: 686, y: 41, width: 100, height: 28), pullsDown: false)
        resPopup.addItems(withTitles: ["1024px", "1440px HD", "1710px"])
        resPopup.selectItem(at: 1)
        resPopup.font = .systemFont(ofSize: 11)
        resPopup.target = self
        resPopup.action = #selector(changeResolution)
        root.addSubview(resPopup)

        permBtn = NSButton(title: "🔓", target: self, action: #selector(openPermissions))
        permBtn.toolTip = "Grant Accessibility & Screen Recording permissions"
        permBtn.frame = NSRect(x: 790, y: 41, width: 30, height: 28)
        permBtn.bezelStyle = .rounded
        permBtn.isHidden = true
        root.addSubview(permBtn)

        let quitBtn = NSButton(title: "✕", target: self, action: #selector(quitApp))
        quitBtn.frame = NSRect(x: 822, y: 41, width: 28, height: 28)
        quitBtn.bezelStyle = .rounded
        quitBtn.font = .boldSystemFont(ofSize: 12)
        root.addSubview(quitBtn)

        statusLabel = NSTextField(labelWithString: "Connecting to FlyMy.AI RTX 6000 Ada GPU...")
        statusLabel.frame = NSRect(x: 16, y: 12, width: width - 32, height: 18)
        statusLabel.font = .monospacedSystemFont(ofSize: 11, weight: .medium)
        statusLabel.textColor = NSColor(white: 0.88, alpha: 0.94)
        statusLabel.lineBreakMode = .byTruncatingTail
        root.addSubview(statusLabel)

        panel.orderFrontRegardless()
    }

    private func refreshPermissionsUi() {
        let trusted = MacExecutor.isAccessibilityTrusted(prompt: false)
        permBtn.isHidden = trusted
        if !trusted && !busy && !speech.isListening {
            setStatus("⚠️ Click 🔓 to allow Accessibility for FlyMy Voice Cursor (needed for global Right ⌥ + clicks)")
        }
    }

    @objc private func openPermissions() {
        _ = MacExecutor.isAccessibilityTrusted(prompt: true)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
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

    private func setupGlobalHoldHotkey() {
        // Conflict-free single-key Push-To-Talk (default: Right ⌥ keyCode 61).
        // Pressing any other key while holding cancels PTT so normal shortcuts (⌥+Backspace, etc.) still work!
        let handleFlags: (NSEvent) -> Void = { [weak self] ev in
            guard let self else { return }
            if ev.keyCode != self.hotkey.keyCode { return }
            let down = self.hotkey.isFlagDown(ev.modifierFlags)
            if down && !self.hotkeyHeld {
                self.hotkeyHeld = true
                self.hotkeyCancelledByCombo = false
                self.hotkeyPressedAt = CFAbsoluteTimeGetCurrent()
                self.beginVoice()
            } else if !down && self.hotkeyHeld {
                self.hotkeyHeld = false
                let heldFor = CFAbsoluteTimeGetCurrent() - self.hotkeyPressedAt
                if self.hotkeyCancelledByCombo || heldFor < 0.14 {
                    self.abortVoiceUiOnly()
                } else {
                    self.endVoiceAndFire()
                }
            }
        }

        let handleKey: (NSEvent) -> Void = { [weak self] ev in
            guard let self else { return }
            // Esc cancels an active multi-step chain immediately
            if ev.keyCode == 53 && self.busy {
                self.cancelChain()
                return
            }
            // Any normal key pressed while holding Right ⌥ means user is doing a shortcut combo, not PTT
            if self.hotkeyHeld {
                self.hotkeyCancelledByCombo = true
                self.abortVoiceUiOnly()
            }
        }

        if let m1 = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: { ev in
            Task { @MainActor in handleFlags(ev) }
        }) { monitors.append(m1) }

        if let m2 = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged, handler: { ev in
            Task { @MainActor in handleFlags(ev) }
            return ev
        }) { monitors.append(m2) }

        if let m3 = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { ev in
            Task { @MainActor in handleKey(ev) }
        }) { monitors.append(m3) }

        if let m4 = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { ev in
            Task { @MainActor in handleKey(ev) }
            return ev
        }) { monitors.append(m4) }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            let cmd = inputField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cmd.isEmpty {
                panel.resignKey()
                fireMultiStepGoal(cmd)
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

    @objc private func changeHotkey() {
        hotkey = PttHotkey(rawValue: hotkeyPopup.indexOfSelectedItem) ?? .rightOption
        pttBtn.title = "Hold \(hotkey.label) to Speak"
        inputField.placeholderString = "Зажми \(hotkey.label) и диктуй цепочку, или введи + Enter..."
        setStatus("Global Push-To-Talk key set to \(hotkey.label)")
    }

    @objc private func changeResolution() {
        switch resPopup.indexOfSelectedItem {
        case 0: maxDim = 1024
        case 2: maxDim = 1710
        default: maxDim = 1440
        }
        setStatus("Capture resolution set to \(maxDim)px")
    }

    @objc private func cancelChain() {
        cancelRequested = true
        setStatus("Stopping chain...")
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

    private func resetPttButton() {
        pttBtn.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.77, blue: 0.37, alpha: 1.0).cgColor
        pttBtn.contentTintColor = .black
        pttBtn.title = "Hold \(hotkey.label) to Speak"
    }

    private func abortVoiceUiOnly() {
        if speech.isListening {
            speech.stopAudioOnly()
            resetPttButton()
            setDotColor(.systemGreen)
        }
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
                self.setStatus("🎤 Listening (\(self.speech.localeId)) - release \(self.hotkey.label) to fire!")
                self.speech.start()
            }
        }
    }

    private func endVoiceAndFire() {
        guard speech.isListening else { return }
        resetPttButton()
        speech.finishAndGetTranscript { [weak self] transcript in
            guard let self else { return }
            if transcript.isEmpty {
                self.setDotColor(.systemGreen)
                self.setStatus("No speech heard - hold \(self.hotkey.label) while speaking")
                return
            }
            self.inputField.stringValue = transcript
            self.fireMultiStepGoal(transcript)
        }
    }

    private func fireMultiStepGoal(_ goal: String) {
        if busy { return }
        busy = true
        cancelRequested = false
        pttBtn.isHidden = true
        stopBtn.isHidden = false
        setDotColor(.systemCyan)

        let targetDim = maxDim
        let ownWindowId = CGWindowID(panel.windowNumber)
        let maxSteps = 6

        Task {
            defer {
                Task { @MainActor in
                    self.busy = false
                    self.cancelRequested = false
                    self.stopBtn.isHidden = true
                    self.pttBtn.isHidden = false
                }
            }

            var history: [String] = []
            var totalGpuMs = 0
            var lastTtft = 0
            var lastCapMs = 0
            var lastKb = 0
            var lastDsl = ""

            do {
                for step in 1...maxSteps {
                    if self.cancelRequested {
                        setDotColor(.systemOrange)
                        setStatus("Stopped after \(step - 1) step(s)")
                        return
                    }
                    let curMouse = MacExecutor.currentMouse()
                    if curMouse.x <= 5 && curMouse.y <= 5 {
                        setDotColor(.systemOrange)
                        setStatus("Kill-switch (0,0) triggered - aborted")
                        return
                    }

                    setStatus("📸 Step \(step)/\(maxSteps) · Capturing \(targetDim)px + RTX 6000 Ada SSE...")
                    let cap = try await captureDesktopJpeg(maxDim: targetDim, excludingWindowID: ownWindowId)
                    lastCapMs = cap.captureMs
                    lastKb = cap.bytes / 1024
                    let bounds = MacExecutor.screenBounds()
                    let frontApp = MacExecutor.frontmostAppName()

                    let execQueue = DispatchQueue(label: "ai.flymy.mac-exec.\(step)")
                    let ring = self.ringOverlay
                    var stepDetails: [String] = []
                    let lock = NSLock()

                    let res = try await gpuClient.streamStep(
                        imageDataUrl: cap.dataUrl,
                        goal: goal,
                        stepNum: step,
                        history: history,
                        screenSize: bounds.size,
                        frontApp: frontApp,
                        onLine: { action in
                            execQueue.async {
                                let detail = MacExecutor.execute(action) { pt in
                                    Task { @MainActor in ring.flash(at: pt) }
                                }
                                lock.lock()
                                stepDetails.append(detail)
                                lock.unlock()
                            }
                        }
                    )

                    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                        execQueue.async { cont.resume() }
                    }

                    totalGpuMs += res.totalMs
                    lastTtft = res.ttftMs
                    lastDsl = res.raw.replacingOccurrences(of: "\n", with: " · ")
                    history.append(contentsOf: stepDetails)

                    if res.sawDone || res.actionCount == 0 {
                        setDotColor(.systemGreen)
                        setStatus("✓ Done (\(step) step\(step == 1 ? "" : "s")) · TTFT \(lastTtft)ms · GPU \(totalGpuMs)ms · Cap \(lastCapMs)ms (\(lastKb)KB) | \(lastDsl)")
                        return
                    }

                    setStatus("⏭ Step \(step) done (\(stepDetails.joined(separator: " -> "))) · waiting for UI to settle...")
                    // Brief settle window so newly opened app or web page renders before next HD capture
                    try? await Task.sleep(nanoseconds: 650_000_000)
                }

                setDotColor(.systemGreen)
                setStatus("✓ Completed \(maxSteps) steps · GPU \(totalGpuMs)ms | \(lastDsl)")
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
