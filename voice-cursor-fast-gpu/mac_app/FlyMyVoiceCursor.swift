import AppKit
import AVFoundation
import CoreGraphics
import CoreText
import ImageIO
import Speech
import UniformTypeIdentifiers

// MARK: - FlyMy.AI Brand Design System (Geist + Studio Light / Night Dark)

func registerBundledGeistFonts() {
    guard let resUrl = Bundle.main.resourceURL?.appendingPathComponent("Fonts") else { return }
    if let files = try? FileManager.default.contentsOfDirectory(at: resUrl, includingPropertiesForKeys: nil) {
        for f in files where f.pathExtension.lowercased() == "ttf" || f.pathExtension.lowercased() == "otf" {
            CTFontManagerRegisterFontsForURL(f as CFURL, .process, nil)
        }
    }
}

func geistFont(_ size: CGFloat, weight: NSFont.Weight = .regular) -> NSFont {
    let base = NSFont(name: "Geist", size: size) ?? NSFont.systemFont(ofSize: size, weight: weight)
    if base.fontName.lowercased().contains("geist") {
        let desc = base.fontDescriptor.addingAttributes([
            .traits: [NSFontDescriptor.TraitKey.weight: weight]
        ])
        return NSFont(descriptor: desc, size: size) ?? base
    }
    return NSFont.systemFont(ofSize: size, weight: weight)
}

func geistMono(_ size: CGFloat, weight: NSFont.Weight = .regular) -> NSFont {
    let base = NSFont(name: "Geist Mono", size: size) ?? NSFont.monospacedSystemFont(ofSize: size, weight: weight)
    if base.fontName.lowercased().contains("geist") {
        let desc = base.fontDescriptor.addingAttributes([
            .traits: [NSFontDescriptor.TraitKey.weight: weight]
        ])
        return NSFont(descriptor: desc, size: size) ?? base
    }
    return NSFont.monospacedSystemFont(ofSize: size, weight: weight)
}

func hexColor(_ hex: UInt32, alpha: CGFloat = 1.0) -> NSColor {
    let r = CGFloat((hex >> 16) & 0xFF) / 255.0
    let g = CGFloat((hex >> 8) & 0xFF) / 255.0
    let b = CGFloat(hex & 0xFF) / 255.0
    return NSColor(srgbRed: r, green: g, blue: b, alpha: alpha)
}

struct FlyMyPalette {
    let isDark: Bool
    let canvas: NSColor
    let surface: NSColor
    let inputBg: NSColor
    let border: NSColor
    let borderStrong: NSColor
    let ink: NSColor
    let inkSecondary: NSColor
    let inkMuted: NSColor
    let primaryBg: NSColor
    let primaryFg: NSColor
    let secondaryBg: NSColor
    let secondaryFg: NSColor
    let brand: NSColor          // FlyMy.AI Violet #6956E5
    let statusLive: NSColor     // Emerald #10B981
    let statusPending: NSColor  // Amber #F59E0B
    let statusDanger: NSColor   // Rose #F43F5E

    static let studio = FlyMyPalette(
        isDark: false,
        canvas: hexColor(0xFAFAF9),
        surface: hexColor(0xFFFFFF, alpha: 0.97),
        inputBg: hexColor(0xFAFAF9),
        border: hexColor(0xE7E5E4),
        borderStrong: hexColor(0xD6D3D1),
        ink: hexColor(0x0A0A0A),
        inkSecondary: hexColor(0x44403C),
        inkMuted: hexColor(0x78716C),
        primaryBg: hexColor(0x0A0A0A),
        primaryFg: hexColor(0xFFFFFF),
        secondaryBg: hexColor(0xFAFAF9),
        secondaryFg: hexColor(0x44403C),
        brand: hexColor(0x6956E5),
        statusLive: hexColor(0x10B981),
        statusPending: hexColor(0xF59E0B),
        statusDanger: hexColor(0xF43F5E)
    )

    static let night = FlyMyPalette(
        isDark: true,
        canvas: hexColor(0x050816),
        surface: hexColor(0x0B0F1A, alpha: 0.96),
        inputBg: hexColor(0x050816),
        border: hexColor(0x1F2937),
        borderStrong: hexColor(0x374151),
        ink: hexColor(0xF9FAFB),
        inkSecondary: hexColor(0xD1D5DB),
        inkMuted: hexColor(0x9CA3AF),
        primaryBg: hexColor(0x6956E5),
        primaryFg: hexColor(0xFFFFFF),
        secondaryBg: hexColor(0x111827),
        secondaryFg: hexColor(0xE5E7EB),
        brand: hexColor(0x6956E5),
        statusLive: hexColor(0x10B981),
        statusPending: hexColor(0xF59E0B),
        statusDanger: hexColor(0xF43F5E)
    )

    static var current: FlyMyPalette {
        AppSettings.shared.themeName == "night" ? .night : .studio
    }
}

func styleFlatButton(_ btn: NSButton, bg: NSColor, fg: NSColor, border: NSColor? = nil, font: NSFont, radius: CGFloat = 8) {
    btn.isBordered = false
    btn.wantsLayer = true
    btn.layer?.cornerRadius = radius
    btn.layer?.backgroundColor = bg.cgColor
    if let b = border {
        btn.layer?.borderWidth = 1.0
        btn.layer?.borderColor = b.cgColor
    } else {
        btn.layer?.borderWidth = 0
    }
    let para = NSMutableParagraphStyle()
    para.alignment = .center
    btn.attributedTitle = NSAttributedString(
        string: btn.title,
        attributes: [.font: font, .foregroundColor: fg, .paragraphStyle: para]
    )
}

// MARK: - Config, Logger & Persistent Settings

let BACKEND_URL = ProcessInfo.processInfo.environment["FLYMY_BACKEND_URL"] ?? "https://backend.flymy.ai"
let DEFAULT_SERVER_NAME = ProcessInfo.processInfo.environment["FLYMY_MAC_CURSOR_SERVER_NAME"] ?? "denis8/voice-cursor-fast-gpu-vllm"
let DEFAULT_SERVER_ID = ProcessInfo.processInfo.environment["FLYMY_MAC_CURSOR_SERVER_ID"] ?? "f777e51c-56f9-4a14-b59f-4d1ae0188564"
let GPU_MODEL = "Qwen/Qwen3-VL-4B-Instruct"

let LOG_FILE_URL: URL = {
    let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("FlyMyVoiceCursor.log")
}()

private let logQueue = DispatchQueue(label: "ai.flymy.voice-cursor.log")

func appendLog(_ line: String) {
    let ts = ISO8601DateFormatter().string(from: Date())
    let entry = "[\(ts)] \(line)\n"
    logQueue.async {
        if let data = entry.data(using: .utf8) {
            if FileManager.default.fileExists(atPath: LOG_FILE_URL.path),
               let fh = try? FileHandle(forWritingTo: LOG_FILE_URL) {
                defer { try? fh.close() }
                _ = try? fh.seekToEnd()
                try? fh.write(contentsOf: data)
            } else {
                try? data.write(to: LOG_FILE_URL)
            }
        }
    }
}

struct HotkeyConfig: Equatable {
    var isModifierOnly: Bool
    var keyCode: UInt16
    var modifiersRaw: UInt
    var label: String

    var modifierFlags: NSEvent.ModifierFlags {
        NSEvent.ModifierFlags(rawValue: modifiersRaw).intersection([.command, .option, .control, .shift, .function])
    }

    static let rightOption = HotkeyConfig(isModifierOnly: true, keyCode: 61, modifiersRaw: NSEvent.ModifierFlags.option.rawValue, label: "Right ⌥")
    static let rightCommand = HotkeyConfig(isModifierOnly: true, keyCode: 54, modifiersRaw: NSEvent.ModifierFlags.command.rawValue, label: "Right ⌘")
    static let fnKey = HotkeyConfig(isModifierOnly: true, keyCode: 63, modifiersRaw: NSEvent.ModifierFlags.function.rawValue, label: "Fn 🌐")
    static let rightShift = HotkeyConfig(isModifierOnly: true, keyCode: 60, modifiersRaw: NSEvent.ModifierFlags.shift.rawValue, label: "Right ⇧")

    static let presets: [HotkeyConfig] = [.rightOption, .rightCommand, .fnKey, .rightShift]
}

final class AppSettings {
    static let shared = AppSettings()
    private let ud = UserDefaults.standard

    var hotkey: HotkeyConfig {
        get {
            guard ud.object(forKey: "hk_keyCode") != nil else { return .rightOption }
            return HotkeyConfig(
                isModifierOnly: ud.bool(forKey: "hk_isModOnly"),
                keyCode: UInt16(ud.integer(forKey: "hk_keyCode")),
                modifiersRaw: UInt(ud.integer(forKey: "hk_mods")),
                label: ud.string(forKey: "hk_label") ?? "Right ⌥"
            )
        }
        set {
            ud.set(newValue.isModifierOnly, forKey: "hk_isModOnly")
            ud.set(Int(newValue.keyCode), forKey: "hk_keyCode")
            ud.set(Int(newValue.modifiersRaw), forKey: "hk_mods")
            ud.set(newValue.label, forKey: "hk_label")
        }
    }

    var localeId: String {
        get { ud.string(forKey: "localeId") ?? "ru-RU" }
        set { ud.set(newValue, forKey: "localeId") }
    }

    var maxDim: Int {
        get {
            let v = ud.integer(forKey: "maxDim")
            return v > 0 ? v : 1440
        }
        set { ud.set(newValue, forKey: "maxDim") }
    }

    var maxSteps: Int {
        get {
            let v = ud.integer(forKey: "maxSteps")
            return v > 0 ? max(1, min(12, v)) : 8
        }
        set { ud.set(max(1, min(12, newValue)), forKey: "maxSteps") }
    }

    var settleMs: Int {
        get {
            let v = ud.integer(forKey: "settleMs")
            return v > 0 ? max(300, min(3000, v)) : 900
        }
        set { ud.set(max(300, min(3000, newValue)), forKey: "settleMs") }
    }

    var alwaysShowHud: Bool {
        get { ud.object(forKey: "alwaysShowHud") == nil ? true : ud.bool(forKey: "alwaysShowHud") }
        set { ud.set(newValue, forKey: "alwaysShowHud") }
    }

    var autoDiscoverGpu: Bool {
        get { ud.object(forKey: "autoDiscoverGpu") == nil ? true : ud.bool(forKey: "autoDiscoverGpu") }
        set { ud.set(newValue, forKey: "autoDiscoverGpu") }
    }

    var customServerId: String {
        get { ud.string(forKey: "customServerId") ?? "" }
        set { ud.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "customServerId") }
    }

    var customApiKey: String {
        get { ud.string(forKey: "customApiKey") ?? "" }
        set { ud.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "customApiKey") }
    }

    var themeName: String {
        get { ud.string(forKey: "themeName") ?? "studio" }
        set { ud.set(newValue, forKey: "themeName") }
    }
}

func loadApiKey() -> String? {
    let saved = AppSettings.shared.customApiKey
    if !saved.isEmpty { return saved }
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

func keyNameForCode(_ code: UInt16) -> String {
    let map: [UInt16: String] = [
        0: "A", 1: "S", 2: "D", 3: "F", 4: "H", 5: "G", 6: "Z", 7: "X", 8: "C", 9: "V",
        11: "B", 12: "Q", 13: "W", 14: "E", 15: "R", 16: "Y", 17: "T", 18: "1", 19: "2",
        20: "3", 21: "4", 22: "6", 23: "5", 24: "=", 25: "9", 26: "7", 27: "-", 28: "8",
        29: "0", 30: "]", 31: "O", 32: "U", 33: "[", 34: "I", 35: "P", 36: "Return",
        37: "L", 38: "J", 39: "'", 40: "K", 41: ";", 42: "\\", 43: ",", 44: "/", 45: "N",
        46: "M", 47: ".", 48: "Tab", 49: "Space", 50: "`", 51: "Delete", 53: "Esc",
        54: "Right ⌘", 55: "Left ⌘", 56: "Left ⇧", 58: "Left ⌥", 59: "Left ⌃",
        60: "Right ⇧", 61: "Right ⌥", 62: "Right ⌃", 63: "Fn 🌐",
        96: "F5", 97: "F6", 98: "F7", 99: "F3", 100: "F8", 101: "F9", 103: "F11",
        109: "F10", 111: "F12", 118: "F4", 120: "F2", 122: "F1"
    ]
    return map[code] ?? "Key(\(code))"
}

// MARK: - Live macOS Accessibility UI Tree Extractor (AXUIElement)

struct AxElementHint {
    let role: String
    let label: String
    let nx: Int
    let ny: Int
}

func extractFrontmostAxElements(maxElements: Int = 45, timeBudgetSec: Double = 0.08) -> (appName: String, windowTitle: String, elements: [AxElementHint]) {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return ("unknown", "", [])
    }
    let appName = app.localizedName ?? "unknown"
    guard AXIsProcessTrusted() else { return (appName, "", []) }

    let axApp = AXUIElementCreateApplication(app.processIdentifier)
    // Enable Chromium/Electron accessibility tree on demand so Chrome web inputs & buttons expose exact coordinates!
    _ = AXUIElementSetAttributeValue(axApp, "AXManualAccessibility" as CFString, kCFBooleanTrue)

    var winVal: CFTypeRef?
    guard AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &winVal) == .success,
          let winRef = winVal else {
        return (appName, "", [])
    }
    let axWin = winRef as! AXUIElement

    func strAttr(_ el: AXUIElement, _ attr: String) -> String {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let s = v as? String else { return "" }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func pointAttr(_ el: AXUIElement, _ attr: String) -> CGPoint? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let ref = v else { return nil }
        var pt = CGPoint.zero
        return AXValueGetValue(ref as! AXValue, .cgPoint, &pt) ? pt : nil
    }

    func sizeAttr(_ el: AXUIElement, _ attr: String) -> CGSize? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let ref = v else { return nil }
        var sz = CGSize.zero
        return AXValueGetValue(ref as! AXValue, .cgSize, &sz) ? sz : nil
    }

    let winTitle = strAttr(axWin, kAXTitleAttribute as String)
    let bounds = CGDisplayBounds(CGMainDisplayID())
    let sw = max(1.0, bounds.width)
    let sh = max(1.0, bounds.height)

    let interactiveRoles: Set<String> = [
        "AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox",
        "AXLink", "AXTab", "AXRadioButton", "AXPopUpButton", "AXCheckBox", "AXMenuButton"
    ]
    let shortRole: [String: String] = [
        "AXButton": "btn", "AXTextField": "input", "AXTextArea": "textarea", "AXSearchField": "search",
        "AXComboBox": "combo", "AXLink": "link", "AXTab": "tab", "AXRadioButton": "tab",
        "AXPopUpButton": "menu", "AXCheckBox": "chk", "AXMenuButton": "menu"
    ]

    var results: [AxElementHint] = []
    var seenKeys: Set<String> = []
    let deadline = CFAbsoluteTimeGetCurrent() + timeBudgetSec

    // BFS so top-level toolbar/tabs/inputs are captured first within the 80ms budget
    var queue: [(AXUIElement, Int)] = [(axWin, 0)]
    var head = 0
    while head < queue.count && results.count < maxElements && CFAbsoluteTimeGetCurrent() < deadline {
        let (el, depth) = queue[head]
        head += 1

        let role = strAttr(el, kAXRoleAttribute as String)
        if interactiveRoles.contains(role) {
            if let pos = pointAttr(el, kAXPositionAttribute as String),
               let sz = sizeAttr(el, kAXSizeAttribute as String),
               sz.width >= 10, sz.height >= 10,
               pos.x + sz.width > 0, pos.y + sz.height > 0,
               pos.x < sw, pos.y < sh {
                let title = strAttr(el, kAXTitleAttribute as String)
                let desc = strAttr(el, kAXDescriptionAttribute as String)
                let ph = strAttr(el, "AXPlaceholderValue")
                let val = (role == "AXTextField" || role == "AXTextArea") ? strAttr(el, kAXValueAttribute as String) : ""
                let rawLabel = [title, desc, ph, val].first(where: { !$0.isEmpty }) ?? ""
                let clean = rawLabel.replacingOccurrences(of: "\n", with: " ").prefix(36)
                let label = clean.isEmpty ? (shortRole[role] ?? "el") : String(clean)
                let cx = Int(max(0, min(1000, ((pos.x + sz.width / 2.0) / sw * 1000.0).rounded())))
                let cy = Int(max(0, min(1000, ((pos.y + sz.height / 2.0) / sh * 1000.0).rounded())))
                let dedup = "\(label)|\(cx / 12)|\(cy / 12)"
                if !seenKeys.contains(dedup) {
                    seenKeys.insert(dedup)
                    results.append(AxElementHint(role: shortRole[role] ?? "el", label: label, nx: cx, ny: cy))
                }
            }
        }

        if depth < 9 {
            var chVal: CFTypeRef?
            if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &chVal) == .success,
               let children = chVal as? [AXUIElement] {
                for child in children.prefix(40) {
                    queue.append((child, depth + 1))
                }
            }
        }
    }

    return (appName, winTitle, results)
}

// MARK: - DSL Model & Parser

enum MacAction {
    case openApp(String)
    case openUrl(String)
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
        let rest = s.split(separator: " ").dropFirst().first.flatMap { Int($0) } ?? 800
        return .waitMs(max(100, min(4000, rest)))
    }
    if up.hasPrefix("U ") || up.hasPrefix("URL ") {
        let rawUrl = String(s.dropFirst(up.hasPrefix("URL ") ? 4 : 2)).trimmingCharacters(in: .whitespaces)
        if !rawUrl.isEmpty {
            let full = rawUrl.contains("://") ? rawUrl : "https://\(rawUrl)"
            return .openUrl(full)
        }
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

    static func screenBounds() -> CGRect { CGDisplayBounds(CGMainDisplayID()) }
    static func currentMouse() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
    static func isScreenCaptureTrusted() -> Bool { CGPreflightScreenCaptureAccess() }

    static func isAccessibilityTrusted(prompt: Bool = false) -> Bool {
        let key = "AXTrustedCheckOptionPrompt" as CFString
        return AXIsProcessTrustedWithOptions([key: prompt] as CFDictionary)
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
            d.flags = flags; d.post(tap: .cghidEventTap)
        }
        usleep(18_000)
        if let u = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            u.flags = flags; u.post(tap: .cghidEventTap)
        }
        usleep(90_000)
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
            usleep(3_500)
        }
        usleep(70_000)
    }

    static func execute(_ action: MacAction, flashRing: @escaping @Sendable (CGPoint) -> Void) -> (detail: String, needsPageWait: Bool) {
        let bounds = screenBounds()
        let cur = currentMouse()
        if cur.x <= 5 && cur.y <= 5 { return ("ABORTED (kill-switch 0,0)", false) }
        switch action {
        case .done: return ("DONE", false)
        case .waitMs(let ms):
            usleep(UInt32(ms) * 1000)
            return ("wait(\(ms)ms)", false)
        case .openApp(let app):
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", app]
            try? p.run()
            p.waitUntilExit()
            usleep(650_000)
            return ("open -a \(app)", true)
        case .openUrl(let url):
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", "Google Chrome", url]
            try? p.run()
            p.waitUntilExit()
            if p.terminationStatus != 0 {
                let p2 = Process()
                p2.executableURL = URL(fileURLWithPath: "/usr/bin/open")
                p2.arguments = [url]
                try? p2.run()
                p2.waitUntilExit()
            }
            usleep(1_400_000)
            return ("openUrl(\(url))", true)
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
            usleep(120_000)
            return ("\(isRight ? "rightClick" : (clicks == 2 ? "doubleClick" : "click"))(\(Int(pt.x)),\(Int(pt.y)))", false)
        case .move(let xn, let yn):
            let pt = CGPoint(x: bounds.origin.x + xn * bounds.width, y: bounds.origin.y + yn * bounds.height)
            smoothMove(to: pt)
            return ("move(\(Int(pt.x)),\(Int(pt.y)))", false)
        case .scroll(let xn, let yn, let dy):
            let pt = CGPoint(x: bounds.origin.x + xn * bounds.width, y: bounds.origin.y + yn * bounds.height)
            smoothMove(to: pt, steps: 4)
            if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0) {
                ev.post(tap: .cghidEventTap)
            }
            usleep(90_000)
            return ("scroll(\(dy))", false)
        case .typeText(let text):
            typeUnicode(text)
            return ("type(\"\(text.prefix(40))\")", false)
        case .hotkey(let keys):
            postHotkey(keys)
            let isNav = keys.contains(where: { $0.lowercased() == "enter" || $0.lowercased() == "return" })
            return ("hotkey(\(keys.joined(separator: "+")))", isNav)
        }
    }
}

// MARK: - Fast Native Screen Capture (Zero ScreenCaptureKit / Zero System Audio Prompt!)

func captureDesktopJpeg(maxDim: Int) async throws -> (dataUrl: String, bytes: Int, captureMs: Int) {
    let t0 = CFAbsoluteTimeGetCurrent()
    let tmp = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("fmy_cap_\(UUID().uuidString).jpg")
    defer { try? FileManager.default.removeItem(at: tmp) }

    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            p.arguments = ["-m", "-x", "-t", "jpg", tmp.path]
            do {
                try p.run()
                p.waitUntilExit()
                if p.terminationStatus == 0 { cont.resume() }
                else { cont.resume(throwing: NSError(domain: "FlyMyVoiceCursor", code: 1, userInfo: [NSLocalizedDescriptionKey: "Screen Recording permission required (enable in System Settings -> Screen Recording, then relaunch)"])) }
            } catch {
                cont.resume(throwing: error)
            }
        }
    }

    guard let src = CGImageSourceCreateWithURL(tmp as CFURL, nil) else {
        throw NSError(domain: "FlyMyVoiceCursor", code: 1, userInfo: [NSLocalizedDescriptionKey: "Screen Recording permission required"])
    }
    let thumbOpts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: maxDim,
        kCGImageSourceCreateThumbnailWithTransform: true
    ]
    guard let scaled = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary),
          let out = NSMutableData() as NSMutableData?,
          let dest = CGImageDestinationCreateWithData(out as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else {
        let raw = try Data(contentsOf: tmp)
        return ("data:image/jpeg;base64,\(raw.base64EncodedString())", raw.count, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded()))
    }
    CGImageDestinationAddImage(dest, scaled, [kCGImageDestinationLossyCompressionQuality: 0.68] as CFDictionary)
    CGImageDestinationFinalize(dest)
    let raw = out as Data
    return ("data:image/jpeg;base64,\(raw.base64EncodedString())", raw.count, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded()))
}

// MARK: - FlyMy.AI Direct GPU SSE Client (Multi-Step + AXUIElement Aware)

let MAC_SYSTEM_PROMPT = """
You are an ultra-fast, accurate REAL macOS multi-step desktop agent running on Qwen3-VL-4B (understands Russian and English voice dictation).
You see the user's real Mac HD screenshot AND the live Accessibility Elements list (role:label@x,y in 0..1000) of the active window, plus Already Done steps.

Output ONLY raw DSL action lines (no markdown, no explanations):
U <url>           - open URL directly in Google Chrome (PREFERRED for visiting websites! e.g. U https://app.flymy.ai)
O <App>           - launch/focus macOS app (Notes, Calculator, Terminal, Safari, Google Chrome, Finder, Telegram, Slack, System Settings, Cursor)
C <x> <y>         - left-click target at 0..1000 (use exact @x,y from Elements when listed!)
D <x> <y>         - double-click at 0..1000
R <x> <y>         - right-click at 0..1000
T <text>          - type exact Russian or English text into focused input
H <keys>          - press hotkey (e.g. H cmd+n, H cmd+t, H cmd+w, H cmd+l, H enter, H escape)
S <x> <y> <dy>    - scroll at (x,y) by dy lines (negative=down, positive=up)
W <ms>            - wait in ms if a page is still loading (e.g. W 1500)
DONE              - emit DONE ONLY when EVERY part of the user's entire request has been executed and verified on screen!

Russian voice dictation mappings (transliterated brands/tools):
- "флаймай" / "flymy" / "флай май" -> https://app.flymy.ai (use U https://app.flymy.ai)
- "тавили" / "тавилли" -> Tavily
- "кинабл" / "кинебл" / "кинэйбл" -> Kinable
- "гугл" -> https://google.com, "ютуб" -> https://youtube.com, "телега"/"телеграм" -> Telegram

CRITICAL multi-step rules:
1. NEVER emit DONE after only opening an app or URL if the user also asked to type a prompt, click something, search, or run an agent!
2. If you need to visit a website (like FlyMy.AI) AND then type a task inside it:
   - Step 1: emit ONLY `U https://app.flymy.ai` (NO DONE!) so the next step gets the loaded FlyMy.AI page + its Elements!
   - Step 2: once FlyMy.AI is visible on screen, ALWAYS click the textarea/input first (`C x y` from Elements), THEN type the user's request (`T ...`), THEN press `H enter` (or click the Run/Send button) -> then `DONE`!
   Example Step 2 (if Elements has textarea:Ask...@512,560):
   C 512 560
   T Найди новости через Kinable и Tavily
   H enter
   DONE
3. Check "Already done" so you never repeat opening the same app/URL twice.
"""

actor FlyMyGpuClient {
    private(set) var apiKey: String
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

    func reconfigure(apiKey: String, autoDiscover: Bool, customServerId: String) async throws -> String {
        self.apiKey = apiKey
        self.relayUrl = nil
        self.relayExp = .distantPast
        if !autoDiscover && !customServerId.isEmpty {
            self.serverId = customServerId
        } else if let found = try? await discoverRunningGpu() {
            self.serverId = found
        } else if !customServerId.isEmpty {
            self.serverId = customServerId
        } else {
            self.serverId = DEFAULT_SERVER_ID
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
           let id = exact["id"] as? String { return id }
        if let anyGpu = rows.first(where: { ($0["status"] as? String) == "running" && ($0["kind"] as? String) == "gpu" }),
           let id = anyGpu["id"] as? String { return id }
        return nil
    }

    private func ensureRelay(force: Bool = false) async throws -> (String, [String: String]) {
        if !force, let url = relayUrl, Date() < relayExp { return (url, relayHeaders) }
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
            throw NSError(domain: "FlyMyGPU", code: 1, userInfo: [NSLocalizedDescriptionKey: "GPU offline: \(txt.prefix(100))"])
        }
        var hdrs: [String: String] = ["Content-Type": "application/json", "Accept": "text/event-stream"]
        if let extra = obj["headers"] as? [String: String] { for (k, v) in extra { hdrs[k] = v } }
        if let tok = obj["token"] as? String, !tok.isEmpty, hdrs["Authorization"] == nil {
            hdrs["Authorization"] = "Bearer \(tok)"
        }
        relayUrl = url
        relayHeaders = hdrs
        relayExp = Date().addingTimeInterval(180)
        return (url, hdrs)
    }

    func pingLatencyMs() async throws -> Int {
        let (url, hdrs) = try await ensureRelay(force: false)
        var req = URLRequest(url: URL(string: "\(url)/v1/chat/completions")!)
        req.httpMethod = "POST"
        for (k, v) in hdrs { req.setValue(v, forHTTPHeaderField: k) }
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "model": GPU_MODEL, "stream": false, "max_tokens": 3, "temperature": 0.0,
            "messages": [["role": "user", "content": "ok"]]
        ])
        let t0 = CFAbsoluteTimeGetCurrent()
        let (_, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            throw NSError(domain: "FlyMyGPU", code: 2, userInfo: [NSLocalizedDescriptionKey: "Ping failed"])
        }
        return Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
    }

    func streamStep(
        imageDataUrl: String,
        goal: String,
        stepNum: Int,
        history: [String],
        screenSize: CGSize,
        frontApp: String,
        windowTitle: String,
        elementsText: String,
        onLine: @escaping @Sendable (MacAction) -> Void
    ) async throws -> (raw: String, ttftMs: Int, totalMs: Int, sawDone: Bool, actionCount: Int, onlyAppOrUrlOpen: Bool) {
        let histBlock = history.isEmpty ? "none" : history.joined(separator: " -> ")
        var lines = [
            "Goal: \(goal)",
            "Step: \(stepNum) | Screen: \(Int(screenSize.width))x\(Int(screenSize.height)) | Active: \(frontApp)\(windowTitle.isEmpty ? "" : " (\(windowTitle.prefix(50)))")",
            "Already done: \(histBlock)"
        ]
        if !elementsText.isEmpty {
            lines.append("Elements: \(elementsText)")
        }
        lines.append("Output raw DSL lines for the immediate next actions (emit DONE ONLY if the entire goal is complete).")
        let userText = lines.joined(separator: "\n")

        let bodyData = try JSONSerialization.data(withJSONObject: [
            "model": GPU_MODEL, "stream": true, "temperature": 0.0, "max_tokens": 140,
            "messages": [
                ["role": "system", "content": MAC_SYSTEM_PROMPT],
                ["role": "user", "content": [
                    ["type": "text", "text": userText],
                    ["type": "image_url", "image_url": ["url": imageDataUrl]]
                ]]
            ]
        ])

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
                    if attempt == 0 && [401, 403, 502, 503].contains(http.statusCode) { relayUrl = nil; continue }
                    throw NSError(domain: "FlyMyGPU", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "GPU HTTP \(http.statusCode)"])
                }

                var fullText = ""
                var emittedCount = 0
                var ttftMs = 0
                var sawDone = false
                var actionCount = 0
                var hasNonOpenAction = false

                func emit(_ line: String) {
                    guard let act = parseDslLine(line) else { return }
                    if case .done = act {
                        sawDone = true
                    } else {
                        actionCount += 1
                        switch act {
                        case .openApp, .openUrl, .waitMs: break
                        default: hasNonOpenAction = true
                        }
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
                        if ttftMs == 0 { ttftMs = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded()) }
                        fullText += delta
                        let ls = fullText.components(separatedBy: "\n")
                        while emittedCount < ls.count - 1 {
                            emit(ls[emittedCount].trimmingCharacters(in: .whitespaces))
                            emittedCount += 1
                        }
                    }
                }
                let ls = fullText.components(separatedBy: "\n")
                while emittedCount < ls.count {
                    emit(ls[emittedCount].trimmingCharacters(in: .whitespaces))
                    emittedCount += 1
                }
                let totalMs = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000).rounded())
                let onlyAppOrUrl = actionCount > 0 && !hasNonOpenAction
                return (fullText.trimmingCharacters(in: .whitespacesAndNewlines), ttftMs == 0 ? totalMs : ttftMs, totalMs, sawDone, actionCount, onlyAppOrUrl)
            } catch {
                lastErr = error
                relayUrl = nil
            }
        }
        throw lastErr ?? NSError(domain: "FlyMyGPU", code: 3, userInfo: [NSLocalizedDescriptionKey: "GPU SSE failed"])
    }
}

// MARK: - Native Speech Recognizer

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
                if !granted { completion(false, "Allow Microphone in System Settings -> Privacy") }
                else { completion(true, "OK") }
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
        req.requiresOnDeviceRecognition = false
        request = req

        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak req] buffer, _ in
            req?.append(buffer)
        }
        audioEngine.prepare()
        do { try audioEngine.start() }
        catch { onError?("Mic start failed: \(error.localizedDescription)"); return }

        isListening = true
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if let res = result {
                    let txt = res.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !txt.isEmpty { self.latestTranscript = txt; self.onPartial?(txt) }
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
        if audioEngine.isRunning { audioEngine.stop(); audioEngine.inputNode.removeTap(onBus: 0) }
        isListening = false
        if !immediate.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { [weak self] in
                guard let self else { return }
                let best = self.latestTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
                self.task?.cancel(); self.task = nil; self.request = nil
                completion(best.isEmpty ? immediate : best)
            }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.38) { [weak self] in
            guard let self else { return }
            let late = self.latestTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
            self.task?.cancel(); self.task = nil; self.request = nil
            completion(late)
        }
    }

    func stopAudioOnly() {
        isListening = false
        if audioEngine.isRunning { audioEngine.stop(); audioEngine.inputNode.removeTap(onBus: 0) }
        request?.endAudio(); request = nil
        task?.cancel(); task = nil
    }
}

// MARK: - Visual Target Ring Overlay & Hold Button

@MainActor
final class ClickRingOverlay {
    private var win: NSWindow?
    func flash(at cgPoint: CGPoint) {
        guard let screen = NSScreen.main else { return }
        let size: CGFloat = 56
        let cocoaY = screen.frame.height - cgPoint.y
        let w = NSWindow(contentRect: NSRect(x: cgPoint.x - size/2, y: cocoaY - size/2, width: size, height: size), styleMask: .borderless, backing: .buffered, defer: false)
        w.isOpaque = false; w.backgroundColor = .clear; w.level = .screenSaver; w.ignoresMouseEvents = true
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let v = NSView(frame: NSRect(x: 0, y: 0, width: size, height: size))
        v.wantsLayer = true; v.layer?.cornerRadius = size/2; v.layer?.borderWidth = 3.0
        v.layer?.borderColor = hexColor(0x6956E5, alpha: 0.95).cgColor
        v.layer?.backgroundColor = hexColor(0x6956E5, alpha: 0.22).cgColor
        w.contentView = v; w.orderFrontRegardless(); win = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak w] in w?.orderOut(nil) }
    }
}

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

// MARK: - Native Settings Window

@MainActor
final class SettingsWindowController: NSWindowController {
    private let onSettingsChanged: () -> Void
    private let onTestGpu: (@escaping @MainActor (String) -> Void) -> Void

    private var hkPresetPopup: NSPopUpButton!
    private var recordHkBtn: NSButton!
    private var currentHkLabel: NSTextField!
    private var themePopup: NSPopUpButton!
    private var langPopup: NSPopUpButton!
    private var resPopup: NSPopUpButton!
    private var maxStepsField: NSTextField!
    private var settleMsField: NSTextField!
    private var alwaysShowCheck: NSButton!
    private var autoDiscoverCheck: NSButton!
    private var serverIdField: NSTextField!
    private var apiKeyField: NSSecureTextField!
    private var testStatusLabel: NSTextField!
    private var permStatusLabel: NSTextField!

    private var isRecordingHotkey = false
    private var recordMonitor: Any?

    init(onSettingsChanged: @escaping () -> Void, onTestGpu: @escaping (@escaping @MainActor (String) -> Void) -> Void) {
        self.onSettingsChanged = onSettingsChanged
        self.onTestGpu = onTestGpu
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 536, height: 564), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        w.title = "FlyMy.AI · Voice Cursor Settings"
        w.backgroundColor = FlyMyPalette.current.canvas
        w.appearance = NSAppearance(named: FlyMyPalette.current.isDark ? .darkAqua : .aqua)
        w.center()
        w.isReleasedWhenClosed = false
        super.init(window: w)
        buildUI()
        syncFromSettings()
    }

    required init?(coder: NSCoder) { fatalError() }

    private func addLabel(_ text: String, x: CGFloat, y: CGFloat, w: CGFloat = 180, section: Bool = false) {
        let p = FlyMyPalette.current
        let lbl = NSTextField(labelWithString: text)
        lbl.frame = NSRect(x: x, y: y, width: w, height: 20)
        lbl.font = section ? geistFont(12.5, weight: .semibold) : geistFont(12.5, weight: .regular)
        lbl.textColor = section ? p.ink : p.inkSecondary
        window?.contentView?.addSubview(lbl)
    }

    private func styleInput(_ tf: NSTextField) {
        let p = FlyMyPalette.current
        tf.font = geistFont(12.5, weight: .regular)
        tf.textColor = p.ink
        tf.backgroundColor = p.surface
        tf.isBezeled = true
        tf.bezelStyle = .roundedBezel
    }

    private func buildUI() {
        guard let v = window?.contentView else { return }
        let p = FlyMyPalette.current
        v.wantsLayer = true
        v.layer?.backgroundColor = p.canvas.cgColor
        var y: CGFloat = 520

        // Header badge
        let header = NSTextField(labelWithString: "FlyMy.AI  ·  Voice Cursor")
        header.frame = NSRect(x: 22, y: y, width: 260, height: 22)
        header.font = geistFont(14, weight: .semibold)
        header.textColor = p.ink
        v.addSubview(header)

        let sub = NSTextField(labelWithString: "Appearance:")
        sub.frame = NSRect(x: 288, y: y + 2, width: 82, height: 18)
        sub.font = geistFont(12, weight: .medium)
        sub.textColor = p.inkMuted
        v.addSubview(sub)

        themePopup = NSPopUpButton(frame: NSRect(x: 372, y: y - 2, width: 142, height: 26), pullsDown: false)
        themePopup.addItems(withTitles: ["Studio Light", "Night Dark"])
        themePopup.font = geistFont(12, weight: .medium)
        themePopup.target = self; themePopup.action = #selector(saveAndNotify)
        v.addSubview(themePopup)

        y -= 36
        addLabel("Push-To-Talk Hotkey", x: 22, y: y, w: 220, section: true)
        y -= 30
        addLabel("Preset key:", x: 22, y: y)
        hkPresetPopup = NSPopUpButton(frame: NSRect(x: 198, y: y - 3, width: 146, height: 26), pullsDown: false)
        hkPresetPopup.addItems(withTitles: HotkeyConfig.presets.map(\.label) + ["Custom"])
        hkPresetPopup.font = geistFont(12, weight: .medium)
        hkPresetPopup.target = self; hkPresetPopup.action = #selector(presetChanged)
        v.addSubview(hkPresetPopup)

        recordHkBtn = NSButton(title: "Record Custom Key...", target: self, action: #selector(toggleRecordHotkey))
        recordHkBtn.frame = NSRect(x: 352, y: y - 3, width: 162, height: 26)
        styleFlatButton(recordHkBtn, bg: p.surface, fg: p.ink, border: p.borderStrong, font: geistFont(12, weight: .medium), radius: 7)
        v.addSubview(recordHkBtn)

        y -= 24
        currentHkLabel = NSTextField(labelWithString: "")
        currentHkLabel.frame = NSRect(x: 198, y: y, width: 316, height: 18)
        currentHkLabel.font = geistMono(11, weight: .regular)
        currentHkLabel.textColor = p.inkMuted
        v.addSubview(currentHkLabel)

        y -= 34
        addLabel("Voice & Vision", x: 22, y: y, w: 220, section: true)
        y -= 30
        addLabel("Speech language:", x: 22, y: y)
        langPopup = NSPopUpButton(frame: NSRect(x: 198, y: y - 3, width: 220, height: 26), pullsDown: false)
        langPopup.addItems(withTitles: ["Russian (ru-RU)", "English (en-US)"])
        langPopup.font = geistFont(12, weight: .medium)
        langPopup.target = self; langPopup.action = #selector(saveAndNotify)
        v.addSubview(langPopup)

        y -= 32
        addLabel("Screenshot resolution:", x: 22, y: y)
        resPopup = NSPopUpButton(frame: NSRect(x: 198, y: y - 3, width: 220, height: 26), pullsDown: false)
        resPopup.addItems(withTitles: ["1024px (Fast)", "1440px (HD - Recommended)", "1710px (Native Display)"])
        resPopup.font = geistFont(12, weight: .medium)
        resPopup.target = self; resPopup.action = #selector(saveAndNotify)
        v.addSubview(resPopup)

        y -= 32
        addLabel("Max chain steps (1-12):", x: 22, y: y)
        maxStepsField = NSTextField(frame: NSRect(x: 198, y: y - 2, width: 64, height: 24))
        styleInput(maxStepsField)
        maxStepsField.target = self; maxStepsField.action = #selector(saveAndNotify)
        v.addSubview(maxStepsField)

        addLabel("Settle delay (ms):", x: 278, y: y, w: 120)
        settleMsField = NSTextField(frame: NSRect(x: 400, y: y - 2, width: 76, height: 24))
        styleInput(settleMsField)
        settleMsField.target = self; settleMsField.action = #selector(saveAndNotify)
        v.addSubview(settleMsField)

        y -= 32
        alwaysShowCheck = NSButton(checkboxWithTitle: "Always show floating HUD pill (uncheck = Menu Bar only until hotkey held)", target: self, action: #selector(saveAndNotify))
        alwaysShowCheck.frame = NSRect(x: 22, y: y, width: 492, height: 22)
        alwaysShowCheck.font = geistFont(12, weight: .regular)
        v.addSubview(alwaysShowCheck)

        y -= 38
        addLabel("FlyMy.AI GPU Connection", x: 22, y: y, w: 240, section: true)
        y -= 28
        autoDiscoverCheck = NSButton(checkboxWithTitle: "Auto-discover running GPU server (voice-cursor-fast-gpu)", target: self, action: #selector(saveAndNotify))
        autoDiscoverCheck.frame = NSRect(x: 22, y: y, width: 472, height: 22)
        autoDiscoverCheck.font = geistFont(12, weight: .regular)
        v.addSubview(autoDiscoverCheck)

        y -= 32
        addLabel("Custom GPU Server ID:", x: 22, y: y)
        serverIdField = NSTextField(frame: NSRect(x: 198, y: y - 2, width: 316, height: 24))
        styleInput(serverIdField)
        serverIdField.placeholderString = DEFAULT_SERVER_ID
        serverIdField.target = self; serverIdField.action = #selector(saveAndNotify)
        v.addSubview(serverIdField)

        y -= 32
        addLabel("API Key override:", x: 22, y: y)
        apiKeyField = NSSecureTextField(frame: NSRect(x: 198, y: y - 2, width: 316, height: 24))
        styleInput(apiKeyField)
        apiKeyField.placeholderString = "(loaded automatically from ~/.flymyai_key or .keys)"
        apiKeyField.target = self; apiKeyField.action = #selector(saveAndNotify)
        v.addSubview(apiKeyField)

        y -= 36
        let testBtn = NSButton(title: "Save & Test GPU", target: self, action: #selector(runGpuTest))
        testBtn.frame = NSRect(x: 198, y: y - 2, width: 140, height: 28)
        styleFlatButton(testBtn, bg: p.primaryBg, fg: p.primaryFg, font: geistFont(12, weight: .medium), radius: 7)
        v.addSubview(testBtn)

        testStatusLabel = NSTextField(labelWithString: "")
        testStatusLabel.frame = NSRect(x: 346, y: y + 3, width: 168, height: 18)
        testStatusLabel.font = geistMono(11, weight: .medium)
        testStatusLabel.textColor = p.inkSecondary
        v.addSubview(testStatusLabel)

        y -= 38
        addLabel("macOS Permissions & Logs", x: 22, y: y, w: 240, section: true)
        y -= 24
        permStatusLabel = NSTextField(labelWithString: "")
        permStatusLabel.frame = NSRect(x: 22, y: y, width: 492, height: 18)
        permStatusLabel.font = geistMono(11, weight: .regular)
        permStatusLabel.textColor = p.inkMuted
        v.addSubview(permStatusLabel)

        y -= 34
        let b1 = NSButton(title: "Accessibility", target: self, action: #selector(openAcc))
        b1.frame = NSRect(x: 22, y: y, width: 112, height: 28)
        styleFlatButton(b1, bg: p.surface, fg: p.ink, border: p.borderStrong, font: geistFont(12, weight: .medium), radius: 7); v.addSubview(b1)
        let b2 = NSButton(title: "Screen Recording", target: self, action: #selector(openScreen))
        b2.frame = NSRect(x: 142, y: y, width: 142, height: 28)
        styleFlatButton(b2, bg: p.surface, fg: p.ink, border: p.borderStrong, font: geistFont(12, weight: .medium), radius: 7); v.addSubview(b2)
        let b3 = NSButton(title: "Microphone", target: self, action: #selector(openMic))
        b3.frame = NSRect(x: 292, y: y, width: 106, height: 28)
        styleFlatButton(b3, bg: p.surface, fg: p.ink, border: p.borderStrong, font: geistFont(12, weight: .medium), radius: 7); v.addSubview(b3)
        let b4 = NSButton(title: "Open Log", target: self, action: #selector(openLog))
        b4.frame = NSRect(x: 406, y: y, width: 108, height: 28)
        styleFlatButton(b4, bg: p.surface, fg: p.brand, border: p.borderStrong, font: geistFont(12, weight: .semibold), radius: 7); v.addSubview(b4)
    }

    func syncFromSettings() {
        let s = AppSettings.shared
        themePopup.selectItem(at: s.themeName == "night" ? 1 : 0)
        let hk = s.hotkey
        if let idx = HotkeyConfig.presets.firstIndex(of: hk) { hkPresetPopup.selectItem(at: idx) }
        else { hkPresetPopup.selectItem(at: HotkeyConfig.presets.count) }
        currentHkLabel.stringValue = "Active: \(hk.label) (keyCode \(hk.keyCode))"
        langPopup.selectItem(at: s.localeId == "en-US" ? 1 : 0)
        resPopup.selectItem(at: s.maxDim <= 1024 ? 0 : (s.maxDim >= 1700 ? 2 : 1))
        maxStepsField.stringValue = "\(s.maxSteps)"
        settleMsField.stringValue = "\(s.settleMs)"
        alwaysShowCheck.state = s.alwaysShowHud ? .on : .off
        autoDiscoverCheck.state = s.autoDiscoverGpu ? .on : .off
        serverIdField.stringValue = s.customServerId
        apiKeyField.stringValue = s.customApiKey
        refreshPerms()
    }

    @objc func refreshPerms() {
        let acc = MacExecutor.isAccessibilityTrusted(prompt: false) ? "OK" : "MISSING"
        let scr = MacExecutor.isScreenCaptureTrusted() ? "OK" : "MISSING"
        let mic = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized ? "OK" : "ASK"
        permStatusLabel.stringValue = "Accessibility: \(acc)  |  Screen Recording: \(scr)  |  Mic: \(mic)"
    }

    @objc private func presetChanged() {
        let idx = hkPresetPopup.indexOfSelectedItem
        if idx >= 0 && idx < HotkeyConfig.presets.count {
            AppSettings.shared.hotkey = HotkeyConfig.presets[idx]
            syncFromSettings()
            onSettingsChanged()
        }
    }

    @objc private func toggleRecordHotkey() {
        if isRecordingHotkey { stopRecordingHotkey(); return }
        isRecordingHotkey = true
        recordHkBtn.title = "Press any key now..."
        currentHkLabel.stringValue = "Press a modifier (Right ⌥/⌘/⇧/Fn) or combo (e.g. ⌥S, F5)..."
        recordMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .flagsChanged]) { [weak self] ev in
            guard let self, self.isRecordingHotkey else { return ev }
            if ev.type == .flagsChanged {
                let mods = ev.modifierFlags.intersection([.command, .option, .control, .shift, .function])
                if !mods.isEmpty && [54, 55, 56, 58, 59, 60, 61, 62, 63].contains(ev.keyCode) {
                    AppSettings.shared.hotkey = HotkeyConfig(isModifierOnly: true, keyCode: ev.keyCode, modifiersRaw: mods.rawValue, label: keyNameForCode(ev.keyCode))
                    self.stopRecordingHotkey(); self.syncFromSettings(); self.onSettingsChanged()
                    return nil
                }
                return ev
            }
            if ev.type == .keyDown {
                if ev.keyCode == 53 { self.stopRecordingHotkey(); self.syncFromSettings(); return nil }
                let mods = ev.modifierFlags.intersection([.command, .option, .control, .shift])
                var lbl = ""
                if mods.contains(.control) { lbl += "⌃" }
                if mods.contains(.option) { lbl += "⌥" }
                if mods.contains(.shift) { lbl += "⇧" }
                if mods.contains(.command) { lbl += "⌘" }
                lbl += keyNameForCode(ev.keyCode)
                AppSettings.shared.hotkey = HotkeyConfig(isModifierOnly: false, keyCode: ev.keyCode, modifiersRaw: mods.rawValue, label: lbl)
                self.stopRecordingHotkey(); self.syncFromSettings(); self.onSettingsChanged()
                return nil
            }
            return ev
        }
    }

    private func stopRecordingHotkey() {
        isRecordingHotkey = false
        recordHkBtn.title = "Record Custom Key..."
        let p = FlyMyPalette.current
        styleFlatButton(recordHkBtn, bg: p.surface, fg: p.ink, border: p.borderStrong, font: geistFont(12, weight: .medium), radius: 7)
        if let m = recordMonitor { NSEvent.removeMonitor(m); recordMonitor = nil }
    }

    @objc private func saveAndNotify() {
        let s = AppSettings.shared
        let nextTheme = themePopup.indexOfSelectedItem == 1 ? "night" : "studio"
        let themeChanged = s.themeName != nextTheme
        s.themeName = nextTheme
        s.localeId = langPopup.indexOfSelectedItem == 1 ? "en-US" : "ru-RU"
        s.maxDim = resPopup.indexOfSelectedItem == 0 ? 1024 : (resPopup.indexOfSelectedItem == 2 ? 1710 : 1440)
        if let v = Int(maxStepsField.stringValue) { s.maxSteps = v }
        if let v = Int(settleMsField.stringValue) { s.settleMs = v }
        s.alwaysShowHud = alwaysShowCheck.state == .on
        s.autoDiscoverGpu = autoDiscoverCheck.state == .on
        s.customServerId = serverIdField.stringValue
        s.customApiKey = apiKeyField.stringValue
        if themeChanged {
            let p = FlyMyPalette.current
            window?.backgroundColor = p.canvas
            window?.appearance = NSAppearance(named: p.isDark ? .darkAqua : .aqua)
            window?.contentView?.subviews.forEach { $0.removeFromSuperview() }
            buildUI()
            syncFromSettings()
        }
        onSettingsChanged()
    }

    @objc private func runGpuTest() {
        saveAndNotify()
        testStatusLabel.stringValue = "Testing..."
        onTestGpu { [weak self] msg in self?.testStatusLabel.stringValue = msg }
    }

    @objc private func openAcc() {
        _ = MacExecutor.isAccessibilityTrusted(prompt: true)
        if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(u) }
    }
    @objc private func openScreen() {
        if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") { NSWorkspace.shared.open(u) }
    }
    @objc private func openMic() {
        if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") { NSWorkspace.shared.open(u) }
    }
    @objc private func openLog() {
        NSWorkspace.shared.open(LOG_FILE_URL)
    }
}

// MARK: - Main App Delegate (Top Menu Bar + Floating HUD + Global Hotkey + AXUIElement Multi-Step Loop)

@MainActor
final class VoiceCursorAppDelegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    private var statusItem: NSStatusItem!
    private var menuStatusLine: NSMenuItem!
    private var menuToggleHud: NSMenuItem!

    private var panel: NSPanel!
    private var hudRoot: NSView!
    private var brandBadge: NSTextField!
    private var statusDot: NSView!
    private var pttBtn: HoldButton!
    private var stopBtn: NSButton!
    private var inputWrap: NSView!
    private var inputField: NSTextField!
    private var langBtn: NSButton!
    private var permBtn: NSButton!
    private var gearBtn: NSButton!
    private var hideBtn: NSButton!
    private var statusLabel: NSTextField!
    private var settingsWC: SettingsWindowController?

    private var gpuClient: FlyMyGpuClient!
    private let speech = NativeSpeechController()
    private let ringOverlay = ClickRingOverlay()

    private var busy = false
    private var cancelRequested = false
    private var hotkeyHeld = false
    private var hotkeyPressedAt: CFAbsoluteTime = 0
    private var hotkeyCancelledByCombo = false
    private var monitors: [Any] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        registerBundledGeistFonts()
        appendLog("FlyMy Voice Cursor launched")

        let key = loadApiKey() ?? ""
        gpuClient = FlyMyGpuClient(apiKey: key)

        buildMenuBarItem()
        buildFloatingPanel()
        setupSpeechCallbacks()
        applySettingsToUi()
        setupGlobalHotkeyMonitors()

        if !AppSettings.shared.alwaysShowHud { panel.orderOut(nil) }

        Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refreshPermissionsUi() }
        }

        reconnectGpu()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showFloatingHud()
        return true
    }

    private func buildMenuBarItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        updateMenuBarIcon(state: "connecting")

        let menu = NSMenu()
        menuStatusLine = NSMenuItem(title: "GPU: Connecting...", action: nil, keyEquivalent: "")
        menuStatusLine.isEnabled = false
        menu.addItem(menuStatusLine)
        menu.addItem(.separator())

        menuToggleHud = NSMenuItem(title: "Hide Floating HUD", action: #selector(toggleHudVisibility), keyEquivalent: "h")
        menuToggleHud.target = self
        menu.addItem(menuToggleHud)

        let settingsItem = NSMenuItem(title: "Settings...", action: #selector(openSettings), keyEquivalent: ",")
        settingsItem.target = self
        menu.addItem(settingsItem)

        let logItem = NSMenuItem(title: "Open Activity Log...", action: #selector(openActivityLog), keyEquivalent: "l")
        logItem.target = self
        menu.addItem(logItem)

        let reconnItem = NSMenuItem(title: "Reconnect GPU", action: #selector(reconnectGpuAction), keyEquivalent: "r")
        reconnItem.target = self
        menu.addItem(reconnItem)

        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "Quit FlyMy Voice Cursor", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    private func updateMenuBarIcon(state: String) {
        guard let btn = statusItem?.button else { return }
        let symbolName: String
        let tint: NSColor
        switch state {
        case "listening": symbolName = "mic.circle.fill"; tint = hexColor(0xF43F5E)
        case "running": symbolName = "sparkles"; tint = hexColor(0x6956E5)
        case "live": symbolName = "waveform.circle.fill"; tint = hexColor(0x6956E5)
        default: symbolName = "waveform.circle"; tint = hexColor(0xF59E0B)
        }
        if let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: "FlyMy Voice Cursor") {
            let cfg = NSImage.SymbolConfiguration(pointSize: 14, weight: .semibold).applying(.init(paletteColors: [tint]))
            btn.image = img.withSymbolConfiguration(cfg)
            btn.image?.isTemplate = false
        } else {
            btn.title = state == "listening" ? "🔴 VC" : "🎙 VC"
        }
        btn.toolTip = "FlyMy Voice Cursor · Hold \(AppSettings.shared.hotkey.label) to speak"
    }

    private func buildFloatingPanel() {
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = 784
        let height: CGFloat = 82
        let rect = NSRect(x: screen.midX - width/2, y: screen.maxY - height - 12, width: width, height: height)

        panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isMovableByWindowBackground = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        hudRoot = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        hudRoot.wantsLayer = true
        hudRoot.layer?.cornerRadius = 16
        hudRoot.layer?.borderWidth = 1.0
        panel.contentView = hudRoot

        statusDot = NSView(frame: NSRect(x: 16, y: 51, width: 8, height: 8))
        statusDot.wantsLayer = true
        statusDot.layer?.cornerRadius = 4
        hudRoot.addSubview(statusDot)

        brandBadge = NSTextField(labelWithString: "FlyMy")
        brandBadge.frame = NSRect(x: 30, y: 45, width: 46, height: 19)
        brandBadge.font = geistFont(12.5, weight: .semibold)
        hudRoot.addSubview(brandBadge)

        pttBtn = HoldButton(frame: NSRect(x: 80, y: 39, width: 156, height: 32))
        pttBtn.onPressDown = { [weak self] in self?.beginVoice() }
        pttBtn.onPressUp = { [weak self] in self?.endVoiceAndFire() }
        hudRoot.addSubview(pttBtn)

        stopBtn = NSButton(title: "■ Stop (Esc)", target: self, action: #selector(cancelChain))
        stopBtn.frame = NSRect(x: 80, y: 39, width: 156, height: 32)
        stopBtn.isHidden = true
        hudRoot.addSubview(stopBtn)

        inputWrap = NSView(frame: NSRect(x: 244, y: 39, width: 382, height: 32))
        inputWrap.wantsLayer = true
        inputWrap.layer?.cornerRadius = 9
        inputWrap.layer?.borderWidth = 1.0
        hudRoot.addSubview(inputWrap)

        inputField = NSTextField(frame: NSRect(x: 10, y: 5, width: 362, height: 21))
        inputField.isBezeled = false
        inputField.drawsBackground = false
        inputField.focusRingType = .none
        inputField.delegate = self
        inputWrap.addSubview(inputField)

        langBtn = NSButton(title: "RU", target: self, action: #selector(toggleLang))
        langBtn.frame = NSRect(x: 634, y: 39, width: 38, height: 32)
        hudRoot.addSubview(langBtn)

        permBtn = NSButton(title: "!", target: self, action: #selector(openSettings))
        permBtn.toolTip = "Grant Accessibility / Screen Recording in Settings"
        permBtn.frame = NSRect(x: 676, y: 39, width: 28, height: 32)
        permBtn.isHidden = true
        hudRoot.addSubview(permBtn)

        gearBtn = NSButton(title: "⚙", target: self, action: #selector(openSettings))
        gearBtn.toolTip = "FlyMy.AI Settings (Theme, Hotkey, Resolution, Chains)"
        gearBtn.frame = NSRect(x: 708, y: 39, width: 32, height: 32)
        hudRoot.addSubview(gearBtn)

        hideBtn = NSButton(title: "–", target: self, action: #selector(hideHudToMenuBar))
        hideBtn.toolTip = "Hide pill to Menu Bar"
        hideBtn.frame = NSRect(x: 744, y: 39, width: 28, height: 32)
        hudRoot.addSubview(hideBtn)

        statusLabel = NSTextField(labelWithString: "Connecting to FlyMy.AI GPU...")
        statusLabel.frame = NSRect(x: 16, y: 11, width: width - 32, height: 18)
        statusLabel.font = geistMono(11, weight: .regular)
        statusLabel.lineBreakMode = .byTruncatingTail
        hudRoot.addSubview(statusLabel)

        applyThemeToHud()
        panel.orderFrontRegardless()
    }

    private func applyThemeToHud() {
        let p = FlyMyPalette.current
        panel.appearance = NSAppearance(named: p.isDark ? .darkAqua : .aqua)
        hudRoot.layer?.backgroundColor = p.surface.cgColor
        hudRoot.layer?.borderColor = p.border.cgColor
        brandBadge.textColor = p.ink
        inputWrap.layer?.backgroundColor = p.inputBg.cgColor
        inputWrap.layer?.borderColor = p.border.cgColor
        inputField.font = geistFont(12.5, weight: .regular)
        inputField.textColor = p.ink
        statusLabel.font = geistMono(11, weight: .regular)
        statusLabel.textColor = p.inkMuted

        styleFlatButton(stopBtn, bg: p.statusDanger, fg: .white, font: geistFont(12, weight: .semibold), radius: 9)
        styleFlatButton(langBtn, bg: p.secondaryBg, fg: p.secondaryFg, border: p.border, font: geistMono(11, weight: .semibold), radius: 8)
        styleFlatButton(permBtn, bg: p.statusPending.withAlphaComponent(0.16), fg: p.statusPending, border: p.statusPending.withAlphaComponent(0.45), font: geistFont(12, weight: .bold), radius: 8)
        styleFlatButton(gearBtn, bg: p.secondaryBg, fg: p.secondaryFg, border: p.border, font: geistFont(13.5, weight: .regular), radius: 8)
        styleFlatButton(hideBtn, bg: p.secondaryBg, fg: p.inkMuted, border: p.border, font: geistFont(13, weight: .medium), radius: 8)
        resetPttButton()
    }

    private func applySettingsToUi() {
        let s = AppSettings.shared
        let p = FlyMyPalette.current
        speech.localeId = s.localeId
        langBtn.title = s.localeId == "en-US" ? "EN" : "RU"
        applyThemeToHud()
        inputField.placeholderAttributedString = NSAttributedString(
            string: "Зажми \(s.hotkey.label) и диктуй (\(s.maxDim)px · AX), или Enter...",
            attributes: [.font: geistFont(12.5, weight: .regular), .foregroundColor: p.inkMuted]
        )
        statusItem?.button?.toolTip = "FlyMy.AI Voice Cursor · Hold \(s.hotkey.label) to speak"
        if s.alwaysShowHud { showFloatingHud() }
        else if !busy && !speech.isListening { panel.orderOut(nil); menuToggleHud.title = "Show Floating HUD" }
        refreshPermissionsUi()
    }

    private func showFloatingHud() { panel.orderFrontRegardless(); menuToggleHud.title = "Hide Floating HUD" }
    @objc private func hideHudToMenuBar() { panel.orderOut(nil); menuToggleHud.title = "Show Floating HUD" }
    @objc private func toggleHudVisibility() { if panel.isVisible { hideHudToMenuBar() } else { showFloatingHud() } }
    @objc private func openActivityLog() { NSWorkspace.shared.open(LOG_FILE_URL) }

    @objc private func openSettings() {
        if settingsWC == nil {
            settingsWC = SettingsWindowController(
                onSettingsChanged: { [weak self] in self?.applySettingsToUi() },
                onTestGpu: { [weak self] done in
                    guard let self else { return }
                    Task {
                        do {
                            guard let key = loadApiKey() else { done("No API key"); return }
                            let s = AppSettings.shared
                            let sid = try await self.gpuClient.reconfigure(apiKey: key, autoDiscover: s.autoDiscoverGpu, customServerId: s.customServerId)
                            let ms = try await self.gpuClient.pingLatencyMs()
                            self.setDotColor(FlyMyPalette.current.statusLive); self.updateMenuBarIcon(state: "live")
                            self.menuStatusLine.title = "GPU LIVE (\(sid.prefix(8))) · \(ms)ms"
                            self.setStatus("GPU LIVE (\(sid.prefix(8))) · ping \(ms)ms · Hold \(s.hotkey.label)")
                            done("OK \(ms)ms (\(sid.prefix(8)))")
                        } catch {
                            self.setDotColor(FlyMyPalette.current.statusPending); self.updateMenuBarIcon(state: "offline")
                            done("ERR: \(error.localizedDescription.prefix(24))")
                        }
                    }
                }
            )
        }
        settingsWC?.syncFromSettings()
        settingsWC?.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func reconnectGpuAction() { reconnectGpu() }

    private func reconnectGpu() {
        Task {
            guard let key = loadApiKey() else {
                setDotColor(.systemOrange); updateMenuBarIcon(state: "offline")
                menuStatusLine.title = "API key missing - open Settings"
                setStatus("⚠️ API key not found - click ⚙ Settings")
                return
            }
            let s = AppSettings.shared
            do {
                let sid = try await gpuClient.reconfigure(apiKey: key, autoDiscover: s.autoDiscoverGpu, customServerId: s.customServerId)
                setDotColor(FlyMyPalette.current.statusLive); updateMenuBarIcon(state: "live")
                menuStatusLine.title = "GPU LIVE (\(sid.prefix(8))) · \(s.hotkey.label)"
                setStatus("GPU LIVE (\(sid.prefix(8))) · Hold \(s.hotkey.label) anywhere (\(s.maxDim)px + AX UI · \(s.maxSteps) steps)")
                appendLog("GPU connected: \(sid)")
            } catch {
                setDotColor(FlyMyPalette.current.statusPending); updateMenuBarIcon(state: "offline")
                menuStatusLine.title = "GPU offline"
                setStatus("GPU offline: \(error.localizedDescription)")
                appendLog("GPU connect error: \(error.localizedDescription)")
            }
        }
    }

    private func refreshPermissionsUi() {
        let trusted = MacExecutor.isAccessibilityTrusted(prompt: false)
        permBtn.isHidden = trusted
        if !trusted && !busy && !speech.isListening {
            setStatus("⚠️ Click 🔓 (or ⚙ Settings) -> allow Accessibility for global \(AppSettings.shared.hotkey.label) & AX UI clicks")
        }
    }

    private func setupSpeechCallbacks() {
        speech.onPartial = { [weak self] txt in
            guard let self else { return }
            self.inputField.stringValue = txt
            self.setStatus("🎤 \(txt)")
        }
        speech.onError = { [weak self] msg in self?.setStatus("Mic: \(msg)") }
    }

    private func setupGlobalHotkeyMonitors() {
        let handleFlags: (NSEvent) -> Void = { [weak self] ev in
            guard let self else { return }
            let hk = AppSettings.shared.hotkey
            if hk.isModifierOnly {
                if ev.keyCode != hk.keyCode { return }
                let down = !ev.modifierFlags.intersection(hk.modifierFlags).isEmpty
                if down && !self.hotkeyHeld {
                    self.hotkeyHeld = true; self.hotkeyCancelledByCombo = false
                    self.hotkeyPressedAt = CFAbsoluteTimeGetCurrent()
                    self.beginVoice()
                } else if !down && self.hotkeyHeld {
                    self.hotkeyHeld = false
                    let heldFor = CFAbsoluteTimeGetCurrent() - self.hotkeyPressedAt
                    if self.hotkeyCancelledByCombo || heldFor < 0.14 { self.abortVoiceUiOnly() }
                    else { self.endVoiceAndFire() }
                }
            } else if self.hotkeyHeld && !hk.modifierFlags.isEmpty {
                if !ev.modifierFlags.contains(hk.modifierFlags) { self.hotkeyHeld = false; self.endVoiceAndFire() }
            }
        }

        let handleKeyDown: (NSEvent) -> Void = { [weak self] ev in
            guard let self else { return }
            if ev.keyCode == 53 && self.busy { self.cancelChain(); return }
            let hk = AppSettings.shared.hotkey
            if hk.isModifierOnly {
                if self.hotkeyHeld { self.hotkeyCancelledByCombo = true; self.abortVoiceUiOnly() }
            } else {
                let mods = ev.modifierFlags.intersection([.command, .option, .control, .shift])
                if ev.keyCode == hk.keyCode && mods == hk.modifierFlags && !ev.isARepeat && !self.hotkeyHeld {
                    self.hotkeyHeld = true; self.beginVoice()
                }
            }
        }

        let handleKeyUp: (NSEvent) -> Void = { [weak self] ev in
            guard let self else { return }
            let hk = AppSettings.shared.hotkey
            if !hk.isModifierOnly && self.hotkeyHeld && ev.keyCode == hk.keyCode {
                self.hotkeyHeld = false; self.endVoiceAndFire()
            }
        }

        if let m = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: { ev in Task { @MainActor in handleFlags(ev) } }) { monitors.append(m) }
        if let m = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged, handler: { ev in Task { @MainActor in handleFlags(ev) }; return ev }) { monitors.append(m) }
        if let m = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { ev in Task { @MainActor in handleKeyDown(ev) } }) { monitors.append(m) }
        if let m = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { ev in Task { @MainActor in handleKeyDown(ev) }; return ev }) { monitors.append(m) }
        if let m = NSEvent.addGlobalMonitorForEvents(matching: .keyUp, handler: { ev in Task { @MainActor in handleKeyUp(ev) } }) { monitors.append(m) }
        if let m = NSEvent.addLocalMonitorForEvents(matching: .keyUp, handler: { ev in Task { @MainActor in handleKeyUp(ev) }; return ev }) { monitors.append(m) }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            let cmd = inputField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cmd.isEmpty { panel.resignKey(); fireMultiStepGoal(cmd) }
            return true
        }
        return false
    }

    @objc private func toggleLang() {
        AppSettings.shared.localeId = AppSettings.shared.localeId == "ru-RU" ? "en-US" : "ru-RU"
        applySettingsToUi()
        setStatus("Voice language: \(AppSettings.shared.localeId)")
    }

    @objc private func cancelChain() { cancelRequested = true; setStatus("Stopping chain...") }
    @objc private func quitApp() { speech.stopAudioOnly(); NSApp.terminate(nil) }
    private func setDotColor(_ color: NSColor) { statusDot.layer?.backgroundColor = color.cgColor }
    private func setStatus(_ text: String) { statusLabel.stringValue = text }

    private func resetPttButton() {
        let p = FlyMyPalette.current
        pttBtn.title = "Hold \(AppSettings.shared.hotkey.label) · Speak"
        styleFlatButton(pttBtn, bg: p.primaryBg, fg: p.primaryFg, font: geistFont(12, weight: .semibold), radius: 9)
    }

    private func abortVoiceUiOnly() {
        if speech.isListening {
            speech.stopAudioOnly(); resetPttButton(); setDotColor(FlyMyPalette.current.statusLive); updateMenuBarIcon(state: "live")
            if !AppSettings.shared.alwaysShowHud { panel.orderOut(nil) }
        }
    }

    private func beginVoice() {
        if busy || speech.isListening { return }
        showFloatingHud()
        speech.requestPermissions { [weak self] ok, msg in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let p = FlyMyPalette.current
                if !ok { self.setDotColor(p.statusPending); self.setStatus(msg); return }
                self.setDotColor(p.statusDanger); self.updateMenuBarIcon(state: "listening")
                self.pttBtn.title = "● Listening..."
                styleFlatButton(self.pttBtn, bg: p.statusDanger, fg: .white, font: geistFont(12, weight: .semibold), radius: 9)
                self.setStatus("Listening (\(self.speech.localeId)) - release \(AppSettings.shared.hotkey.label) to fire")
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
                self.setDotColor(.systemGreen); self.updateMenuBarIcon(state: "live")
                self.setStatus("No speech heard - hold \(AppSettings.shared.hotkey.label) while speaking")
                if !AppSettings.shared.alwaysShowHud { self.panel.orderOut(nil) }
                return
            }
            self.inputField.stringValue = transcript
            self.fireMultiStepGoal(transcript)
        }
    }

    private func fireMultiStepGoal(_ goal: String) {
        if busy { return }
        showFloatingHud()
        busy = true; cancelRequested = false
        pttBtn.isHidden = true; stopBtn.isHidden = false
        setDotColor(FlyMyPalette.current.brand); updateMenuBarIcon(state: "running")

        let targetDim = AppSettings.shared.maxDim
        let maxSteps = AppSettings.shared.maxSteps
        let baseSettleMs = AppSettings.shared.settleMs
        let isMultiPartGoal = goal.split(separator: " ").count >= 4
        appendLog("=== GOAL: \(goal) (res=\(targetDim)px, maxSteps=\(maxSteps)) ===")

        Task {
            defer {
                Task { @MainActor in
                    self.busy = false; self.cancelRequested = false
                    self.stopBtn.isHidden = true; self.pttBtn.isHidden = false
                    self.updateMenuBarIcon(state: "live")
                    if !AppSettings.shared.alwaysShowHud {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
                            guard let self, !self.busy, !self.speech.isListening, !AppSettings.shared.alwaysShowHud else { return }
                            self.panel.orderOut(nil)
                        }
                    }
                }
            }

            var history: [String] = []
            var totalGpuMs = 0
            var lastTtft = 0
            var lastKb = 0
            var lastDsl = ""

            do {
                for step in 1...maxSteps {
                    if self.cancelRequested {
                        setDotColor(.systemOrange); setStatus("Stopped after \(step - 1) step(s)")
                        appendLog("Stopped by user after step \(step - 1)")
                        return
                    }
                    let curMouse = MacExecutor.currentMouse()
                    if curMouse.x <= 5 && curMouse.y <= 5 {
                        setDotColor(.systemOrange); setStatus("Kill-switch (0,0) triggered - aborted")
                        appendLog("Kill-switch triggered")
                        return
                    }

                    // Extract real macOS AXUIElement coordinates of active window BEFORE hiding pill
                    let ax = extractFrontmostAxElements(maxElements: 45, timeBudgetSec: 0.08)
                    let elemText = ax.elements.map { "\($0.role):\($0.label)@\($0.nx),\($0.ny)" }.joined(separator: " | ")

                    setStatus("📸 Step \(step)/\(maxSteps) · \(targetDim)px + \(ax.elements.count) AX elements -> RTX 6000 Ada...")
                    panel.alphaValue = 0.0
                    let cap: (dataUrl: String, bytes: Int, captureMs: Int)
                    do {
                        cap = try await captureDesktopJpeg(maxDim: targetDim)
                    } catch {
                        panel.alphaValue = 1.0
                        throw error
                    }
                    panel.alphaValue = 1.0
                    lastKb = cap.bytes / 1024
                    let bounds = MacExecutor.screenBounds()

                    let execQueue = DispatchQueue(label: "ai.flymy.mac-exec.\(step)")
                    let ring = self.ringOverlay
                    var stepDetails: [String] = []
                    var anyPageWait = false
                    let lock = NSLock()

                    let res = try await gpuClient.streamStep(
                        imageDataUrl: cap.dataUrl,
                        goal: goal,
                        stepNum: step,
                        history: history,
                        screenSize: bounds.size,
                        frontApp: ax.appName,
                        windowTitle: ax.windowTitle,
                        elementsText: elemText,
                        onLine: { action in
                            execQueue.async {
                                let (detail, needsWait) = MacExecutor.execute(action) { pt in
                                    Task { @MainActor in ring.flash(at: pt) }
                                }
                                lock.lock()
                                stepDetails.append(detail)
                                if needsWait { anyPageWait = true }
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
                    appendLog("Step \(step): app=\(ax.appName) ax=\(ax.elements.count) cap=\(cap.captureMs)ms (\(lastKb)KB) ttft=\(res.ttftMs)ms gpu=\(res.totalMs)ms dsl=[\(lastDsl)] exec=\(stepDetails) sawDone=\(res.sawDone)")

                    // Guard against premature DONE when step 1 only opened an app/URL for a multi-part request!
                    let prematureDone = (step == 1 && res.onlyAppOrUrlOpen && isMultiPartGoal)
                    if (res.sawDone && !prematureDone) || res.actionCount == 0 {
                        setDotColor(.systemGreen)
                        setStatus("✓ Done (\(step) step\(step == 1 ? "" : "s")) · TTFT \(lastTtft)ms · GPU \(totalGpuMs)ms · AX \(ax.elements.count) | \(lastDsl)")
                        return
                    }

                    let waitMs = anyPageWait ? max(1600, baseSettleMs) : baseSettleMs
                    setStatus("⏭ Step \(step) (\(stepDetails.joined(separator: " -> "))) · waiting \(waitMs)ms for UI...")
                    try? await Task.sleep(nanoseconds: UInt64(waitMs) * 1_000_000)
                }

                setDotColor(.systemGreen)
                setStatus("✓ Completed \(maxSteps) steps · GPU \(totalGpuMs)ms | \(lastDsl)")
            } catch {
                setDotColor(.systemRed)
                setStatus("Error: \(error.localizedDescription)")
                appendLog("ERROR: \(error.localizedDescription)")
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
