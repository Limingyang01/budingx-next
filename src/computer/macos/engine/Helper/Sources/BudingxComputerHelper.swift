import AppKit
import AXorcist
import CoreGraphics
import Foundation
import PeekabooAutomationKit
import PeekabooFoundation

// Budingx private macOS Computer Use helper.
// This file is original Budingx code; it links the vendored Peekaboo automation core
// (MIT) and exposes only the operations the Node host authorizes.

struct HelperError: Error {
    let code: String
    let message: String
}

func fail(_ code: String, _ message: String) -> HelperError {
    HelperError(code: code, message: message)
}

func anyInt(_ value: Any?) -> Int? {
    if let value = value as? Int { return value }
    if let value = value as? Int64 { return Int(value) }
    if let value = value as? Double { return value.isFinite ? Int(value.rounded()) : nil }
    if let number = value as? NSNumber, !(value is Bool) { return number.intValue }
    return nil
}

func anyDouble(_ value: Any?) -> Double? {
    if let value = value as? Double { return value }
    if let value = value as? Int { return Double(value) }
    if let number = value as? NSNumber, !(value is Bool) { return number.doubleValue }
    return nil
}

func anyString(_ value: Any?) -> String? {
    if let value = value as? String { return value }
    return nil
}

func anyBool(_ value: Any?) -> Bool? {
    if let value = value as? Bool { return value }
    if let number = value as? NSNumber { return number.boolValue }
    return nil
}

func dict(_ value: Any?) -> [String: Any] {
    value as? [String: Any] ?? [:]
}

func array(_ value: Any?) -> [Any] {
    value as? [Any] ?? []
}

func jsonString(_ object: Any) -> String {
    guard JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object, options: []),
          let text = String(data: data, encoding: .utf8)
    else { return "{}" }
    return text
}

func boundsDictionary(_ rect: CGRect) -> [String: Any] {
    [
        "x": Int(rect.origin.x.rounded()),
        "y": Int(rect.origin.y.rounded()),
        "width": max(0, Int(rect.size.width.rounded())),
        "height": max(0, Int(rect.size.height.rounded())),
    ]
}

func contentBlocks(_ object: [String: Any], imageData: Data? = nil) -> [String: Any] {
    var blocks: [[String: Any]] = [["type": "text", "text": jsonString(object)]]
    if let imageData {
        blocks.append([
            "type": "image",
            "mimeType": "image/png",
            "data": imageData.base64EncodedString(),
        ])
    }
    return ["content": blocks]
}

func actionContent(_ fields: [String: Any] = [:]) -> [String: Any] {
    var value: [String: Any] = ["ok": true]
    for (key, item) in fields { value[key] = item }
    return contentBlocks(value)
}

func chordKey(_ raw: String) -> String {
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch lower {
    case "control": return "ctrl"
    case "command", "meta", "super", "win", "windows": return "cmd"
    case "option": return "alt"
    case "enter": return "return"
    default: return lower
    }
}

struct TargetInfo {
    let windowId: Int
    let pid: Int32
    let startedAt: String
    let app: String
    let path: String
    let title: String
    let bounds: CGRect

    init?(params: [String: Any]) {
        guard let rawId = params["windowId"], let id = anyInt(rawId), id > 0,
              let rawPid = params["pid"], let pidValue = anyInt(rawPid), pidValue > 0,
              let rawBounds = params["bounds"] as? [String: Any],
              let x = anyDouble(rawBounds["x"]), let y = anyDouble(rawBounds["y"]),
              let width = anyDouble(rawBounds["width"]), let height = anyDouble(rawBounds["height"]),
              width > 0, height > 0
        else { return nil }
        self.windowId = id
        self.pid = Int32(pidValue)
        self.startedAt = anyString(params["processStartedAt"]) ?? ""
        self.app = anyString(params["app"]) ?? ""
        self.path = anyString(params["appPath"]) ?? ""
        self.title = anyString(params["title"]) ?? ""
        self.bounds = CGRect(x: x, y: y, width: width, height: height)
    }

    var windowObservation: [String: Any] {
        [
            "hwnd": String(self.windowId),
            "processId": Int(self.pid),
            "app": self.app,
            "title": self.title,
        ]
    }
}

struct WindowObservation {
    let target: TargetInfo
    let id: String
    let elements: [DetectedElement]

    func matches(_ other: TargetInfo) -> Bool {
        target.windowId == other.windowId && target.pid == other.pid &&
            target.startedAt == other.startedAt && target.path == other.path &&
            target.bounds == other.bounds && target.title == other.title
    }

    func token(_ element: DetectedElement) -> String { self.id + ":" + element.id }

    func resolve(_ token: String, for target: TargetInfo) -> DetectedElement? {
        guard self.matches(target) else { return nil }
        return self.elements.first { self.token($0) == token }
    }
}

@MainActor
final class Helper {
    let overlay = TaskOverlay()
    let apps: ApplicationService
    let windows: WindowManagementService
    let capture: ScreenCaptureService
    let automation: UIAutomationService
    let snapshots: InMemorySnapshotManager
    let screens: ScreenService
    let permissions: PermissionsService
    let ocrService: OCRService

    // The helper serves one selection. Never reuse engine-local IDs across observations.
    private var observation: WindowObservation?

    init() {
        let logging = LoggingService(subsystem: "dev.budingx.computer")
        let feedback = NoopAutomationFeedbackClient()
        let apps = ApplicationService()
        let snapshots = InMemorySnapshotManager(options: .init(maxSnapshots: 1))
        self.apps = apps
        self.snapshots = snapshots
        self.capture = ScreenCaptureService(loggingService: logging, feedbackClient: feedback)
        self.automation = UIAutomationService(
            snapshotManager: snapshots,
            loggingService: logging,
            feedbackClient: feedback)
        self.windows = WindowManagementService(applicationService: apps, feedbackClient: feedback)
        self.screens = ScreenService()
        self.permissions = PermissionsService()
        self.ocrService = OCRService()
    }

    func requireTarget(_ params: [String: Any]) throws -> TargetInfo {
        guard let target = TargetInfo(params: params) else {
            throw fail("invalid", "缺少有效的窗口目标")
        }
        return target
    }

    func windowContext(_ target: TargetInfo, maxDepth: Int = 6, maxNodes: Int = 500) -> WindowContext {
        WindowContext(
            applicationName: target.app,
            applicationBundlePath: target.path.isEmpty ? nil : target.path,
            applicationProcessId: target.pid,
            applicationProcessStartIdentity: UInt64(target.startedAt),
            windowTitle: target.title,
            windowID: target.windowId,
            windowBounds: target.bounds,
            windowMutationIdentity: SystemIdentityResolver.windowMutationIdentity(windowID: CGWindowID(target.windowId)),
            traversalBudget: AXTraversalBudget(
                maxDepth: maxDepth,
                maxElementCount: maxNodes,
                maxChildrenPerNode: 250),
            requiresFreshAccessibilityTree: true,
            allowApplicationScopedAccessibilityFallback: false)
    }

    func captureWindow(_ target: TargetInfo) async throws -> CaptureResult {
        try await self.capture.captureWindow(
            windowID: CGWindowID(target.windowId),
            visualizerMode: .none,
            scale: .logical1x)
    }

    func elementPayload(_ element: DetectedElement) -> [String: Any] {
        let attributes = element.attributes
        let role = attributes["role"] ?? element.type.rawValue
        let subrole = attributes["subrole"] ?? ""
        let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField" ||
            attributes["isPassword"] == "true" || attributes["secure"] == "true"
        let focused = element.isFocused == true || attributes["focused"] == "true"
        var row: [String: Any] = [
            "elementId": self.observation?.token(element) ?? "",
            "role": role,
            "type": element.type.rawValue,
            "label": element.label ?? "",
            "title": attributes["title"] ?? element.label ?? "",
            "bounds": boundsDictionary(element.bounds),
            "enabled": element.isEnabled,
            "focused": focused,
            "isActionable": element.isActionable,
            "secure": secure,
        ]
        if !secure, let value = element.value { row["value"] = value }
        if let identifier = attributes["identifier"], !identifier.isEmpty { row["identifier"] = identifier }
        if !subrole.isEmpty { row["subrole"] = subrole }
        if let description = attributes["description"], !description.isEmpty { row["description"] = description }
        return row
    }

    func remember(_ snapshotId: String, _ detection: ElementDetectionResult, target: TargetInfo) {
        self.observation = WindowObservation(target: target, id: snapshotId, elements: detection.elements.all)
    }

    private func checkedIdentity(_ target: TargetInfo) throws -> WindowMutationIdentity {
        guard let identity = SystemIdentityResolver.windowMutationIdentity(windowID: CGWindowID(target.windowId)),
              identity.ownerProcessIdentifier == target.pid,
              String(identity.ownerProcessStartIdentity) == target.startedAt
        else {
            self.observation = nil
            throw fail("not_found", "窗口身份已变化，请重新观察")
        }
        return identity
    }

    private func related(_ element: AXUIElement, _ key: String) -> AXUIElement? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &raw) == .success, let raw,
              CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return unsafeDowncast(raw, to: AXUIElement.self)
    }

    // Never infer a parent from the process name or relative z-order.
    private func focusedWindow(_ pid: pid_t) -> (id: Int, owner: Int?)? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.2)
        guard let window = related(app, "AXFocusedWindow") else { return nil }
        let resolver = AXWindowResolver()
        guard let id = resolver.windowID(from: window) else { return nil }
        if let parent = related(window, "AXParent"), let owner = resolver.windowID(from: parent),
           owner > 0, owner != id { return (Int(id), Int(owner)) }
        return (Int(id), nil)
    }

    private func checkFront(_ target: TargetInfo) throws {
        try overlay.checkInput()
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid,
              focusedWindow(target.pid)?.id == target.windowId else { throw fail("focus", "目标已失去焦点") }
        _ = try checkedIdentity(target)
    }

    func listWindows() async throws -> [[String: Any]] {
        let output = try await self.apps.listApplications()
        var rows: [[String: Any]] = []
        for app in output.data.applications {
            guard app.processIdentifier > 0, app.processIdentifier != getpid(), app.windowCount > 0 else { continue }
            guard let listed = try? await self.apps.listWindows(for: "PID:\(app.processIdentifier)", timeout: nil)
            else { continue }
            let focused = app.isActive ? focusedWindow(app.processIdentifier) : nil
            for window in listed.data.windows {
                guard window.windowID > 0, window.bounds.width >= 1, window.bounds.height >= 1 else { continue }
                guard window.layer <= 0 else { continue }
                let foreground = focused.map { $0.id == window.windowID } ?? (window.isFrontmost == true)
                guard let path = app.bundlePath ?? app.executablePath, !path.isEmpty else { continue }
                rows.append([
                    "windowId": window.windowID,
                    "pid": Int(app.processIdentifier),
                    "processStartedAt": app.processStartIdentity.map(String.init) ?? "0",
                    "app": app.name,
                    "path": path,
                    "bundleId": app.bundleIdentifier ?? "",
                    "title": window.title,
                    "bounds": boundsDictionary(window.bounds),
                    "foreground": foreground,
                    "ownerWindowId": foreground ? (focused?.owner ?? 0) : 0,
                    "minimized": window.isMinimized,
                    "onScreen": window.isOnScreen,
                ])
            }
        }
        return rows
    }

    func makeObservation(_ params: [String: Any], includeImage: Bool) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let maxDepth = anyInt(params["maxDepth"]) ?? 6
        let maxNodes = anyInt(params["maxNodes"]) ?? 500
        self.observation = nil
        let snapshotId = try await self.snapshots.createSnapshot()
        let capture = try await self.captureWindow(target)
        let context = self.windowContext(target, maxDepth: maxDepth, maxNodes: maxNodes)
        let detection = try await self.automation.detectElements(
            in: capture.imageData,
            snapshotId: snapshotId,
            windowContext: context)
        self.remember(snapshotId, detection, target: target)
        let width = max(0, Int(capture.metadata.size.width.rounded()))
        let height = max(0, Int(capture.metadata.size.height.rounded()))
        var meta: [String: Any] = [
            "ok": true,
            "snapshotId": snapshotId,
            "windowObservation": target.windowObservation,
            "elements": detection.elements.all.map { self.elementPayload($0) },
            "truncated": detection.metadata.truncationInfo?.isTruncated ?? false,
        ]
        if includeImage {
            meta["screenshot"] = [
                "bounds": boundsDictionary(target.bounds),
                "width": width,
                "height": height,
                "method": "window",
            ]
            return contentBlocks(meta, imageData: capture.imageData)
        }
        return contentBlocks(meta)
    }

    func screenshot(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let capture = try await self.captureWindow(target)
        let width = max(0, Int(capture.metadata.size.width.rounded()))
        let height = max(0, Int(capture.metadata.size.height.rounded()))
        let meta: [String: Any] = [
            "ok": true,
            "windowObservation": target.windowObservation,
            "screenshot": [
                "bounds": boundsDictionary(target.bounds),
                "width": width,
                "height": height,
                "method": "window",
            ],
        ]
        return contentBlocks(meta, imageData: capture.imageData)
    }

    func runOCR(_ params: [String: Any], includeImage: Bool) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let capture = try await self.captureWindow(target)
        guard let result = try? await self.ocrService.recognizeText(in: capture.imageData, timeoutSeconds: 8)
        else { throw fail("ocr", "文字识别不可用") }
        let width = max(1.0, target.bounds.width)
        let height = max(1.0, target.bounds.height)
        var lines: [[String: Any]] = []
        for observation in result.observations {
            let box = observation.boundingBox
            let bounds = CGRect(
                x: target.bounds.minX + box.minX * width,
                y: target.bounds.minY + (1 - box.maxY) * height,
                width: box.width * width,
                height: box.height * height)
            lines.append([
                "text": observation.text,
                "confidence": Double(observation.confidence),
                "bounds": boundsDictionary(bounds),
            ])
        }
        let query = anyString(params["query"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let matched = query.isEmpty ? lines : lines.filter {
            (anyString($0["text"]) ?? "").localizedCaseInsensitiveContains(query)
        }
        let meta: [String: Any] = [
            "ok": true,
            "windowObservation": target.windowObservation,
            "text": matched.map { anyString($0["text"]) ?? "" }.joined(separator: "\n"),
            "lines": matched,
            "lineCount": lines.count,
            "query": query,
            "complete": result.isComplete,
            "source": "ocr",
            "screenshot": [
                "bounds": boundsDictionary(target.bounds),
                "width": Int(capture.metadata.size.width.rounded()),
                "height": Int(capture.metadata.size.height.rounded()),
                "method": "window",
            ],
        ]
        return contentBlocks(meta, imageData: includeImage ? capture.imageData : nil)
    }

    func find(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let query = (anyString(params["query"]) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { throw fail("invalid", "query 不能为空") }
        let maxDepth = anyInt(params["maxDepth"]) ?? 8
        let maxNodes = anyInt(params["maxNodes"]) ?? 1200
        self.observation = nil
        let snapshotId = try await self.snapshots.createSnapshot()
        let capture = try await self.captureWindow(target)
        let context = self.windowContext(target, maxDepth: maxDepth, maxNodes: maxNodes)
        let detection = try await self.automation.detectElements(
            in: capture.imageData,
            snapshotId: snapshotId,
            windowContext: context)
        self.remember(snapshotId, detection, target: target)
        let controlType = (anyString(params["controlType"]) ?? "").lowercased()
        let needle = query.lowercased()
        let matches = detection.elements.all.filter { element in
            let attributes = element.attributes
            if !controlType.isEmpty {
                let role = (attributes["role"] ?? element.type.rawValue).lowercased()
                if !role.contains(controlType) && !element.type.rawValue.lowercased().contains(controlType) {
                    return false
                }
            }
            let secure = attributes["role"] == "AXSecureTextField" ||
                attributes["subrole"] == "AXSecureTextField"
            let fields = [
                element.label ?? "",
                secure ? "" : (element.value ?? ""),
                attributes["title"] ?? "",
                attributes["identifier"] ?? "",
                attributes["description"] ?? "",
                element.type.rawValue,
            ]
            return fields.contains { $0.lowercased().contains(needle) }
        }
        var meta: [String: Any] = [
            "ok": true,
            "windowObservation": target.windowObservation,
            "snapshotId": snapshotId,
            "query": query,
            "matches": Array(matches.prefix(anyInt(params["maxResults"]) ?? 25).map { self.elementPayload($0) }),
            "count": matches.count,
            "source": "ax",
        ]
        if matches.isEmpty, anyBool(params["ocrFallback"]) ?? true {
            let fallback = try await self.runOCR(params, includeImage: false)
            let blocks = array(fallback["content"])
            if let first = blocks.first as? [String: Any], let text = anyString(first["text"]),
               let data = text.data(using: .utf8),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                meta["ocr"] = [
                    "text": object["text"] ?? "",
                    "lines": object["lines"] ?? [],
                    "source": "ocr",
                ]
            }
        }
        return contentBlocks(meta)
    }

    func elementInfo(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        if let elementId = anyString(params["elementId"]), !elementId.isEmpty {
            guard let element = self.observation?.elements.first(where: { $0.id == elementId }) else {
                throw fail("not_found", "未找到该元素的当前快照")
            }
            let meta: [String: Any] = [
                "ok": true,
                "windowObservation": target.windowObservation,
                "element": self.elementPayload(element),
            ]
            return contentBlocks(meta)
        }
        guard let x = anyInt(params["x"]), let y = anyInt(params["y"]) else {
            throw fail("invalid", "需要 elementId 或坐标 x/y")
        }
        let point = CGPoint(x: Double(x), y: Double(y))
        var found = self.observation?.elements.first { $0.bounds.contains(point) }
        if found == nil {
            _ = try await self.makeObservation(params, includeImage: false)
            found = self.observation?.elements.first { $0.bounds.contains(point) }
        }
        guard let element = found else { throw fail("not_found", "该位置未找到可访问元素") }
        let meta: [String: Any] = [
            "ok": true,
            "windowObservation": target.windowObservation,
            "element": self.elementPayload(element),
        ]
        return contentBlocks(meta)
    }

    private func containsProtectedFields(_ target: TargetInfo) async throws -> Bool {
        let detection = try await self.automation.inspectAccessibilityTree(
            windowContext: self.windowContext(target, maxDepth: 8, maxNodes: 1200))
        return detection.elements.all.contains { element in
            let attributes = element.attributes
            return attributes["role"] == "AXSecureTextField" ||
                attributes["subrole"] == "AXSecureTextField" ||
                attributes["isPassword"] == "true" ||
                attributes["secure"] == "true"
        }
    }

    func hasProtectedContent(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let secure = try await self.containsProtectedFields(target)
        return contentBlocks([
            "ok": true,
            "protected": secure,
            "windowObservation": target.windowObservation,
        ])
    }

    func click(_ params: [String: Any], type: ClickType) async throws -> [String: Any] {
        _ = try self.requireTarget(params)
        let elementId = anyString(params["elementId"]) ?? ""
        let clickTarget: ClickTarget
        if !elementId.isEmpty {
            clickTarget = .elementId(elementId)
        } else if let x = anyInt(params["x"]), let y = anyInt(params["y"]) {
            clickTarget = .coordinates(CGPoint(x: Double(x), y: Double(y)))
        } else {
            throw fail("invalid", "需要 elementId 或坐标 x/y")
        }
        let snapshotId = self.observation?.id
        try await self.automation.click(target: clickTarget, clickType: type, snapshotId: snapshotId)
        return actionContent()
    }

    func move(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        guard let x = anyInt(params["x"]), let y = anyInt(params["y"]) else {
            throw fail("invalid", "需要坐标 x/y")
        }
        _ = target
        try await self.automation.moveMouse(
            to: CGPoint(x: Double(x), y: Double(y)),
            duration: 0,
            steps: 1,
            profile: .linear)
        return actionContent()
    }

    func drag(_ params: [String: Any]) async throws -> [String: Any] {
        _ = try self.requireTarget(params)
        let points = array(params["path"]).compactMap { item -> CGPoint? in
            let point = dict(item)
            guard let x = anyInt(point["x"]), let y = anyInt(point["y"]) else { return nil }
            return CGPoint(x: Double(x), y: Double(y))
        }
        guard points.count == 2, array(params["path"]).count == 2,
              (anyString(params["button"]) ?? "left") == "left", let first = points.first, let last = points.last else {
            throw fail("invalid", "仅支持左键两点直线拖动")
        }
        try overlay.checkPoint(first)
        try overlay.checkPoint(last)
        let request = DragOperationRequest(
            from: first,
            to: last,
            duration: 300,
            steps: 12,
            modifiers: nil,
            button: .left,
            profile: .linear)
        try await self.automation.drag(request)
        return actionContent()
    }

    func scroll(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let elementId = anyString(params["elementId"]) ?? ""
        let pointX = anyInt(params["x"])
        let pointY = anyInt(params["y"])
        let dy = anyInt(params["deltaY"]) ?? (params["deltaX"] == nil ? 480 : 0)
        let dx = anyInt(params["deltaX"]) ?? 0
        let direction: PeekabooFoundation.ScrollDirection
        let magnitude: Int
        if abs(dy) >= abs(dx), dy != 0 {
            direction = dy > 0 ? .down : .up
            magnitude = abs(dy)
        } else if dx != 0 {
            direction = dx > 0 ? .right : .left
            magnitude = abs(dx)
        } else {
            return actionContent(["moved": false])
        }
        let amount = max(1, Int((Double(magnitude) / 120.0).rounded()))
        let snapshotId = self.observation?.id
        if !elementId.isEmpty {
            let request = ScrollRequest(
                direction: direction,
                amount: amount,
                target: elementId,
                point: nil,
                smooth: false,
                delay: 0,
                snapshotId: snapshotId,
                foreground: false)
            try await self.automation.scroll(request)
        } else if let pointX, let pointY {
            let request = ScrollRequest(
                direction: direction,
                amount: amount,
                target: nil,
                point: CGPoint(x: Double(pointX), y: Double(pointY)),
                smooth: false,
                delay: 0,
                snapshotId: snapshotId,
                foreground: false)
            try await self.automation.scroll(request)
        } else if let snapshotId {
            let center = CGPoint(x: target.bounds.midX, y: target.bounds.midY)
            let request = ScrollRequest(
                direction: direction,
                amount: amount,
                target: nil,
                point: center,
                smooth: false,
                delay: 0,
                snapshotId: snapshotId,
                foreground: false)
            try await self.automation.scroll(request)
        } else {
            throw fail("invalid", "滚动需要元素、坐标或先观察窗口")
        }
        return actionContent()
    }

    private func keyboardIdentity(_ target: TargetInfo) async throws -> WindowMutationIdentity {
        if try await self.containsProtectedFields(target) {
            throw fail("protected", "目标含受保护内容")
        }
        let front = try await self.apps.getFrontmostApplication()
        guard front.processIdentifier == target.pid else { throw fail("focus", "目标已失去焦点") }
        try self.checkFront(target)
        return try self.checkedIdentity(target)
    }

    func typeText(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        guard let text = anyString(params["text"]), !text.isEmpty else {
            throw fail("invalid", "text 不能为空")
        }
        let identity = try await self.keyboardIdentity(target)
        _ = try await self.automation.typeActions(
            [.text(text)],
            cadence: .fixed(milliseconds: 10),
            snapshotId: self.observation?.id,
            expectedWindowIdentity: identity,
            expectedWindowBounds: identity.capturedBounds ?? target.bounds)
        return actionContent()
    }

    func keypress(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let keys = array(params["keys"]).compactMap { anyString($0) }
        guard !keys.isEmpty, params["thenKeys"] == nil else { throw fail("invalid", "每次仅支持一组按键") }
        let identity = try await self.keyboardIdentity(target)
        try await self.automation.hotkey(
            keys: keys.map(chordKey).joined(separator: ","),
            holdDuration: 40,
            expectedWindowIdentity: identity,
            expectedWindowBounds: identity.capturedBounds ?? target.bounds)
        return actionContent(["chordsSent": 1])
    }

    func focus(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        guard let elementId = anyString(params["elementId"]), !elementId.isEmpty else {
            throw fail("invalid", "需要 elementId")
        }
        let snapshotId = self.observation?.id ?? ""
        guard !snapshotId.isEmpty else { throw fail("not_found", "请先观察窗口") }
        guard let identity = SystemIdentityResolver.windowMutationIdentity(windowID: CGWindowID(target.windowId)) else {
            throw fail("not_found", "目标窗口身份不可用")
        }
        let windowBounds = identity.capturedBounds ?? target.bounds
        _ = try await self.automation.focusExactElementWithOutcome(
            target: .elementId(elementId),
            snapshotId: snapshotId,
            expectedWindowIdentity: identity,
            expectedWindowBounds: windowBounds)
        return actionContent()
    }

    func invoke(_ params: [String: Any]) async throws -> [String: Any] {
        _ = try self.requireTarget(params)
        guard let elementId = anyString(params["elementId"]), !elementId.isEmpty else {
            throw fail("invalid", "需要 elementId")
        }
        let snapshotId = self.observation?.id
        guard let snapshotId else { throw fail("not_found", "请先观察窗口") }
        let action = (anyString(params["action"]) ?? "default").lowercased()
        let actionName: String
        switch action {
        case "expand": actionName = "AXExpand"
        case "collapse": actionName = "AXCollapse"
        case "scroll_into_view", "scrollintoview": actionName = "AXScrollToVisible"
        default: actionName = "AXPress"
        }
        try await self.automation.performAction(
            target: elementId,
            actionName: actionName,
            snapshotId: snapshotId)
        return actionContent()
    }

    func setValue(_ params: [String: Any]) async throws -> [String: Any] {
        _ = try self.requireTarget(params)
        guard let elementId = anyString(params["elementId"]), !elementId.isEmpty else {
            throw fail("invalid", "需要 elementId")
        }
        guard let value = anyString(params["value"]) else {
            throw fail("invalid", "需要字符串 value")
        }
        let snapshotId = self.observation?.id
        guard let snapshotId else { throw fail("not_found", "请先观察窗口") }
        try await self.automation.setValue(
            target: elementId,
            value: .string(value),
            snapshotId: snapshotId)
        return actionContent()
    }

    func activateWindow(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let windowTarget = WindowTarget.windowId(target.windowId)
        if let windows = try? await self.apps.listWindows(for: "PID:\(target.pid)", timeout: nil),
           let current = windows.data.windows.first(where: { $0.windowID == target.windowId }),
           current.isMinimized {
            try overlay.checkInput()
            try await self.windows.restoreWindow(target: windowTarget)
        }
        try overlay.checkInput()
        try await self.windows.focusWindow(target: windowTarget)
        return actionContent(["activated": true])
    }

    func closeWindow(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        try await self.windows.closeWindow(target: .windowId(target.windowId))
        return actionContent(["closed": true])
    }

    func moveWindow(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        guard let x = anyInt(params["x"]), let y = anyInt(params["y"]) else {
            throw fail("invalid", "需要坐标 x/y")
        }
        try await self.windows.moveWindow(
            target: .windowId(target.windowId),
            to: CGPoint(x: Double(x), y: Double(y)))
        return actionContent()
    }

    func listApplications() async throws -> [[String: Any]] {
        let output = try await self.apps.listApplications()
        return output.data.applications.map { app in
            [
                "name": app.name,
                "bundleId": app.bundleIdentifier ?? "",
                "path": app.bundlePath ?? app.executablePath ?? "",
                "pid": Int(app.processIdentifier),
                "running": true,
            ]
        }
    }

    func launch(_ params: [String: Any]) async throws -> [String: Any] {
        guard let path = anyString(params["path"]), path.hasPrefix("/"),
              path.lowercased().hasSuffix(".app"),
              FileManager.default.fileExists(atPath: path),
              URL(fileURLWithPath: path).resolvingSymlinksInPath().path == path,
              anyBool(params["activate"]) == true else {
            throw fail("invalid", "需要已登记应用的真实 .app 路径及宿主启动请求")
        }
        // Non-activating launch only verifies an already running application.
        let request = ApplicationLaunchRequest(applicationIdentifier: path, activates: true)
        let app = try await self.apps.launchApplication(request: request)
        return actionContent(["launched": true, "name": app.name, "pid": Int(app.processIdentifier)])
    }

    func handle(op: String, params: [String: Any]) async throws -> [String: Any] {
        var params = params
        if params["windowId"] != nil {
            let target = try self.requireTarget(params)
            if let previous = self.observation, !previous.matches(target) {
                self.observation = nil
            }
            if op != "activate_window" { _ = try self.checkedIdentity(target) }
            if ["click", "double_click", "move", "drag", "scroll", "type_text", "keypress", "focus",
                "invoke", "set_value", "close_window", "move_window"].contains(op) {
                try checkFront(target)
                if let x = anyDouble(params["x"]), let y = anyDouble(params["y"]) {
                    try overlay.checkPoint(CGPoint(x: x, y: y))
                }
            }
            if op == "activate_window" { try overlay.checkInput() }
            if let token = anyString(params["elementId"]) {
                guard let element = self.observation?.resolve(token, for: target)
                else { throw fail("not_found", "元素已失效，请重新观察当前窗口") }
                params["elementId"] = element.id
            }
            if ["activate_window", "close_window", "move_window", "screenshot"].contains(op) {
                self.observation = nil
            }
        }
        switch op {
        case "ping":
            let status = self.permissions.checkAllPermissions()
            return actionContent(["version": 2, "overlay": true, "screenRecording": status.screenRecording,
                                  "accessibility": status.accessibility, "postEvent": status.postEvent])
        case "overlayPrepare", "overlayShow", "overlayClose":
            return try overlay.handle(op, params)
        case "permissions":
            let status = self.permissions.checkAllPermissions()
            return contentBlocks([
                "screenRecording": status.screenRecording,
                "accessibility": status.accessibility,
                "postEvent": status.postEvent,
                "ok": status.screenRecording && status.accessibility,
            ])
        case "windows":
            return contentBlocks(["windows": try await self.listWindows()])
        case "displays":
            let list = self.screens.listScreens().map { screen -> [String: Any] in
                [
                    "id": String(screen.displayID),
                    "bounds": boundsDictionary(screen.frame),
                    "workArea": boundsDictionary(screen.visibleFrame),
                    "primary": screen.isPrimary,
                    "dpi": Double(screen.scaleFactor) * 72.0,
                    "scale": Double(screen.scaleFactor),
                ]
            }
            return contentBlocks(["displays": list])
        case "applications":
            return contentBlocks(["applications": try await self.listApplications()])
        case "launch":
            return try await self.launch(params)
        case "snapshot":
            return try await self.makeObservation(params, includeImage: anyBool(params["includeScreenshot"]) ?? true)
        case "accessibility_tree":
            return try await self.makeObservation(params, includeImage: false)
        case "screenshot":
            return try await self.screenshot(params)
        case "ocr":
            return try await self.runOCR(params, includeImage: anyBool(params["includeScreenshot"]) ?? false)
        case "find":
            return try await self.find(params)
        case "element_info":
            return try await self.elementInfo(params)
        case "hasProtectedContent":
            return try await self.hasProtectedContent(params)
        case "click":
            let button = (anyString(params["button"]) ?? "left").lowercased()
            let type: ClickType = button == "right" ? .right : button == "middle" ? .middle : .single
            return try await self.click(params, type: type)
        case "double_click":
            guard (anyString(params["button"]) ?? "left") == "left" else {
                throw fail("invalid", "双击仅支持左键")
            }
            return try await self.click(params, type: .double)
        case "move":
            return try await self.move(params)
        case "drag":
            return try await self.drag(params)
        case "scroll":
            return try await self.scroll(params)
        case "type_text":
            return try await self.typeText(params)
        case "keypress":
            return try await self.keypress(params)
        case "focus":
            return try await self.focus(params)
        case "invoke":
            return try await self.invoke(params)
        case "set_value":
            return try await self.setValue(params)
        case "activate_window":
            return try await self.activateWindow(params)
        case "close_window":
            return try await self.closeWindow(params)
        case "move_window":
            return try await self.moveWindow(params)
        default:
            throw fail("unsupported", "不支持的操作：\(op)")
        }
    }
}

@MainActor
func writeFrame(_ frame: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: frame) else { exit(1) }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

@main
struct BudingxComputerHelper {
    @MainActor
    static func process(_ line: String, helper: Helper) async {
        guard let request = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
              let id = anyInt(request["id"]), let op = anyString(request["op"]) else { exit(1) }
        do {
            let result = try await helper.handle(op: op, params: dict(request["params"]))
            writeFrame(["id": id, "ok": true, "result": result])
        } catch {
            let code = (error as? HelperError)?.code ?? "failed"
            writeFrame(["id": id, "ok": false, "error": ["code": code]])
        }
    }

    @MainActor
    static func main() {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        let helper = Helper()
        // Only this queue waits for replies. The reader can always see EOF and
        // AppKit can handle button presses while an async operation is pending.
        let requests = DispatchQueue(label: "budingx.computer.requests")
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine() {
                let finished = DispatchSemaphore(value: 0)
                requests.async {
                    Task { @MainActor in
                        await process(line, helper: helper)
                        finished.signal()
                    }
                    finished.wait()
                }
                // A one-line ping piped by CI must flush before EOF. Never drain
                // pending desktop input after losing the parent.
                if let frame = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
                   frame["op"] as? String == "ping" {
                    requests.sync {}
                }
            }
            exit(0)
        }
        application.run()
    }
}
