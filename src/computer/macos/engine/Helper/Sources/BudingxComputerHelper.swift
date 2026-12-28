import AppKit
import AXorcist
import CoreGraphics
import Foundation
import PeekabooAutomationKit
import PeekabooFoundation

// Budingx private macOS Computer Use helper.
// This file is original Budingx code; it links the vendored Peekaboo automation core
// (MIT) and exposes only the operations the Node host authorizes.

// Quartz and AppKit use opposite vertical axes, both in logical screen points.
func appKitPoint(_ point: CGPoint, primaryTop: CGFloat) -> CGPoint {
    CGPoint(x: point.x, y: primaryTop - point.y)
}

struct HelperError: Error {
    let code: String
    let message: String
}

private struct PickerFailure: Error {
    let failure: DesktopActionFailure
    let phase: String?
}

private struct ActivationFailure: Error {
    let phase: String
    let space: String
    let failure: DesktopActionFailure?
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

// Preserve the engine's dispatch evidence separately from any business effect.
func engineReceipt(_ outcome: DesktopActionOutcome) -> [String: Any] {
    var receipt: [String: Any] = ["state": outcome.state.rawValue, "evidence": outcome.evidence.rawValue,
                   "retrySafety": outcome.retrySafety.rawValue]
    if let delivery = outcome.delivery {
        receipt["mechanism"] = delivery.mechanism.rawValue
        receipt["mode"] = delivery.mode.rawValue
    }
    if let count = outcome.dispatchState.unitCount { receipt["units"] = count.rawValue }
    return receipt
}

func actionReceipt(_ outcome: DesktopActionOutcome?, _ fields: [String: Any] = [:]) throws -> [String: Any] {
    guard let outcome else { throw fail("input_unknown", "缺少操作回执") }
    var result = fields
    result["receipt"] = engineReceipt(outcome)
    switch outcome.state {
    case .confirmedChange, .confirmedNoChange:
        result["verification"] = "observed"
    case .dispatchedUnverified:
        result["verification"] = "sent"
    case .refused:
        throw fail("not_dispatched", "引擎拒绝派发")
    case .partial, .indeterminate, .suspectedNoop:
        result["verification"] = "unconfirmed"
    @unknown default:
        throw fail("input_unknown", "未知的操作回执")
    }
    return result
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

struct WindowFocus {
    let id: Int
    let owner: Int?
    let role: String
    let source: String
    let search: Bool
    let picker: Bool

    func canNavigateToFolder(_ keys: [String], prepared: Bool) -> Bool {
        (picker || (prepared && role == "sheet")) && keys.map(chordKey).sorted() == ["cmd", "g", "shift"]
    }

    // Match Peekaboo's open-panel identifiers. Never grant file input on
    // a save panel, an arbitrary sheet title, or the navigation chord alone.
    static func identifiesOpenPanel(_ identifier: String) -> Bool {
        identifier == "open-panel" || identifier.contains("NSOpenPanel")
    }

    static func hasOpenPanelControls(primary: String, cancel: Bool, browser: Bool, pathField: Bool) -> Bool {
        guard cancel else { return false }
        let title = primary.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if pathField && ["go", "前往", "前往文件夹", "前往檔案夾"].contains(title) { return true }
        return browser && ["open", "打开", "打開", "choose", "选择", "選擇"].contains(title)
    }

    func canFind(_ keys: [String]) -> Bool {
        role == "window" && owner == nil && !picker && keys.map(chordKey).sorted() == ["cmd", "f"]
    }

    func matches(_ target: TargetInfo) -> Bool {
        id == target.windowId && role == target.windowRole &&
            (owner ?? 0) == target.owner && picker == target.filePicker &&
            (!target.requireSearchFocus || search)
    }

    static func inserted(_ text: String, before: String?, after: String?) -> Bool {
        guard let before, let after, !text.isEmpty, after != before else { return false }
        return after == text || after == before + text
    }

    static func canEdit(role: String, enabled: Bool?, focused: Bool, writableSelection: Bool) -> Bool {
        guard enabled != false else { return false }
        let standard = ["AXTextField", "AXSearchField", "AXTextArea", "AXComboBox"].contains(role)
        if standard && enabled == true { return true }
        return (standard || role == "AXGroup" || role == "AXUnknown") && focused && writableSelection
    }

    static func isSearch(_ role: String?, _ subrole: String?, _ placeholder: String?) -> Bool {
        guard role == "AXTextField" || role == "AXSearchField", subrole != "AXSecureTextField" else { return false }
        return role == "AXSearchField" || subrole == "AXSearchField" ||
            ["search", "搜索", "搜尋"].contains(placeholder?.lowercased() ?? "")
    }
}

struct TargetInfo {
    let windowRole: String
    let owner: Int
    let requireSearchFocus: Bool
    let foregroundDispatch: Bool
    let filePicker: Bool
    let windowId: Int
    let pid: Int32
    let startedAt: String
    let app: String
    let path: String
    let title: String
    let bounds: CGRect

    init?(params: [String: Any]) {
        guard let rawId = params["windowId"], let id = anyInt(rawId), id > 0, CGWindowID(exactly: id) != nil,
              let rawPid = params["pid"], let pidValue = anyInt(rawPid), pidValue > 0, Int32(exactly: pidValue) != nil,
              let rawBounds = params["bounds"] as? [String: Any],
              let x = anyDouble(rawBounds["x"]), let y = anyDouble(rawBounds["y"]),
              let width = anyDouble(rawBounds["width"]), let height = anyDouble(rawBounds["height"]),
              width > 0, height > 0
        else { return nil }
        self.windowId = id
        self.windowRole = anyString(params["windowRole"]) ?? "window"
        self.owner = anyInt(params["ownerWindowId"]) ?? 0
        self.requireSearchFocus = anyBool(params["requireSearchFocus"]) == true
        self.foregroundDispatch = anyString(params["dispatch"]) == "foreground"
        self.filePicker = anyBool(params["filePicker"]) == true
        self.pid = Int32(pidValue)
        self.startedAt = anyString(params["processStartedAt"]) ?? ""
        self.app = anyString(params["app"]) ?? ""
        self.path = anyString(params["appPath"]) ?? ""
        self.title = anyString(params["title"]) ?? ""
        self.bounds = CGRect(x: x, y: y, width: width, height: height)
    }

    var usesForegroundClick: Bool {
        windowRole == "sheet" || (foregroundDispatch && windowRole == "window" && owner == 0 && !filePicker)
    }

    func matchesBounds(_ live: CGRect) -> Bool {
        abs(bounds.minX - live.minX) <= 0.5 && abs(bounds.minY - live.minY) <= 0.5 &&
        abs(bounds.width - live.width) <= 0.5 && abs(bounds.height - live.height) <= 0.5
    }

    func hitFailure(_ point: CGPoint, mouseWindow: Int, ownerPID: Int, bounds live: CGRect,
                    sheetVerified: Bool = false) -> String? {
        guard bounds.contains(point), live.contains(point) else { return "hit_outside" }
        guard mouseWindow > 0 else { return "hit_missing" }
        guard mouseWindow == windowId else { return "hit_window" }
        guard ownerPID == Int(pid) else { return "hit_owner" }
        // Host bounds are rounded to whole screen points.
        guard matchesBounds(live) else { return "hit_bounds" }
        if windowRole == "sheet", !sheetVerified { return "hit_sheet" }
        return nil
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
            target.windowRole == other.windowRole && target.filePicker == other.filePicker &&
            target.owner == other.owner &&
            target.startedAt == other.startedAt && target.path == other.path &&
            target.bounds == other.bounds && target.title == other.title
    }

    func token(_ element: DetectedElement) -> String { self.id + ":" + element.id }

    func resolve(_ token: String, for target: TargetInfo) -> DetectedElement? {
        guard self.matches(target) else { return nil }
        return self.elements.first { $0.attributes["source"] != "ocr" && self.token($0) == token }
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
    let observer: DesktopObservationService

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
        self.observer = DesktopObservationService(
            screenCapture: self.capture, automation: self.automation, applications: apps,
            screens: self.screens, snapshotManager: snapshots, ocrRecognizer: self.ocrService)
    }

    func requireTarget(_ params: [String: Any]) throws -> TargetInfo {
        guard let target = TargetInfo(params: params) else {
            throw fail("invalid", "缺少有效的窗口目标")
        }
        return target
    }

    func windowContext(_ target: TargetInfo, maxDepth: Int = 12, maxNodes: Int = 1000) -> WindowContext {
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

    // Peekaboo resolves the exact target, coordinates capture and AX, repairs
    // semantic labels and attests the capture. Only publish in-memory evidence.
    nonisolated static func observationRequest(windowID: CGWindowID, mode: DetectionMode,
                                               scale: CaptureScalePreference, budget: AXTraversalBudget,
                                               snapshotID: String?) -> DesktopObservationRequest {
        DesktopObservationRequest(
            target: .windowID(windowID),
            capture: DesktopCaptureOptions(scale: scale),
            detection: DesktopDetectionOptions(
                mode: mode, traversalBudget: budget, requiresFreshAccessibilityTree: mode != .none),
            output: DesktopObservationOutputOptions(snapshotID: snapshotID, includeImageData: true),
            timeout: DesktopObservationTimeouts(ocr: 8))
    }

    private func observeWindow(_ target: TargetInfo, _ params: [String: Any],
                               mode: DetectionMode, scale: CaptureScalePreference = .logical1x)
        async throws -> DesktopObservationResult {
        self.observation = nil
        let before = try checkedIdentity(target)
        var id: String?
        if mode != .none { id = try await snapshots.createSnapshot() }
        let budget = AXTraversalBudget(
            maxDepth: anyInt(params["maxDepth"]) ?? AXTraversalBudget.defaultMaxDepth,
            maxElementCount: anyInt(params["maxNodes"]) ?? AXTraversalBudget.defaultMaxElementCount)
        let result = try await observer.observe(Self.observationRequest(
            windowID: CGWindowID(target.windowId), mode: mode, scale: scale, budget: budget, snapshotID: id))
        let after = try checkedIdentity(target)
        guard before == after, result.target.window?.windowID == target.windowId,
              result.target.app?.processIdentifier == target.pid,
              let bounds = result.target.window?.bounds, target.matchesBounds(bounds)
        else { throw fail("not_found", "观察时窗口身份或位置变化") }
        if let id {
            guard let map = result.elements, map.snapshotId == id,
                  map.metadata.windowContext?.windowID == target.windowId,
                  map.metadata.windowContext?.applicationProcessId == target.pid
            else { throw fail("not_found", "观察结果不属于当前窗口") }
            try await snapshots.storeDetectionResult(snapshotId: id, result: map)
            remember(id, map, target: target)
        }
        return result
    }

    nonisolated static func truncation(_ info: DetectionTruncationInfo?) -> [String: Bool] {
        guard let info else { return [:] }
        return ["depth": info.maxDepthReached, "elements": info.maxElementCountReached,
                "children": info.maxChildrenPerNodeReached, "deadline": info.deadlineReached,
                "incompleteAX": info.incompleteAccessibilityRead]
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
        if attributes["source"] == "ocr" {
            row.removeValue(forKey: "elementId")
            row["source"] = "ocr"
            row["isActionable"] = false
        }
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

    private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    private func belongs(_ element: AXUIElement, to pid: pid_t) -> Bool {
        var actual: pid_t = 0
        return AXUIElementGetPid(element, &actual) == .success && actual == pid
    }

    private func isOpenPanel(_ panel: AXUIElement, pid: pid_t) -> Bool {
        guard belongs(panel, to: pid) else { return false }
        let identifier = attribute(panel, "AXIdentifier") as? String ?? ""
        if identifier == "save-panel" || identifier.contains("NSSavePanel") { return false }
        if WindowFocus.identifiesOpenPanel(identifier) { return true }
        var primary = ""
        var cancel = false
        if let button = related(panel, "AXDefaultButton"), belongs(button, to: pid) {
            primary = attribute(button, "AXTitle") as? String ?? ""
        }
        if let button = related(panel, "AXCancelButton") { cancel = belongs(button, to: pid) }
        var browser = false
        var pathField = false
        var pending = [panel]
        var index = 0
        // Inspect siblings before deep file lists. Some panels expose only
        // OKButton/CancelButton descendants instead of AXDefaultButton.
        while index < pending.count && index < 96 {
            let node = pending[index]
            index += 1
            guard belongs(node, to: pid) else { continue }
            let role = attribute(node, "AXRole") as? String ?? ""
            if ["AXBrowser", "AXOutline", "AXTable"].contains(role) {
                browser = true
                continue
            }
            if role == "AXButton" || role == "AXTextField" {
                let name = attribute(node, "AXIdentifier") as? String
                if role == "AXButton", name == "CancelButton" { cancel = true }
                if role == "AXButton", name == "OKButton", primary.isEmpty {
                    primary = attribute(node, "AXTitle") as? String ?? ""
                }
                if role == "AXTextField", name == "PathTextField" { pathField = true }
                continue
            }
            if index > 1 && (role == "AXWindow" || role == "AXSheet") { continue }
            let children = attribute(node, "AXChildren") as? [AXUIElement] ?? []
            pending.append(contentsOf: children.prefix(min(24, 96 - pending.count)))
        }
        return WindowFocus.hasOpenPanelControls(primary: primary, cancel: cancel, browser: browser, pathField: pathField)
    }

    // Only AX relationships can prove ownership. A frontmost process alone cannot.
    private func focusedWindow(_ pid: pid_t) -> (focus: WindowFocus, receiver: AXUIElement?, panel: AXUIElement)? {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.2)
        let resolver = AXWindowResolver()
        func verifiedID(_ element: AXUIElement) -> Int? {
            guard belongs(element, to: pid), let id = resolver.windowID(from: element), id > 0,
                  SystemIdentityResolver.windowMutationIdentity(windowID: id)?.ownerProcessIdentifier == pid
            else { return nil }
            return Int(id)
        }
        let primary = related(app, "AXFocusedWindow")
        // Some apps expose their focused child only through the system-wide AX root.
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.2)
        let local = related(app, "AXFocusedUIElement")
        var field = local
        if local.map({ textReceiver($0) }) != true,
           let global = related(system, "AXFocusedUIElement"), belongs(global, to: pid),
           textReceiver(global) {
            field = global
        }
        if let field, !belongs(field, to: pid) { return nil }
        let fieldWindow = field.flatMap { related($0, "AXWindow") }
        let primaryID = primary.flatMap { verifiedID($0) }
        let fieldID = fieldWindow.flatMap { verifiedID($0) }
        guard let root = primaryID == nil ? fieldWindow : primary, var id = primaryID ?? fieldID else { return nil }
        var panel = root
        var owner: Int?
        var sheet = attribute(root, "AXRole") as? String == "AXSheet"
        if let parent = related(root, "AXParent"), let parentID = verifiedID(parent), parentID != id {
            owner = parentID
        }
        let dialog = ["AXDialog", "AXSystemDialog"].contains(attribute(root, "AXSubrole") as? String ?? "")
        let rootID = attribute(root, "AXIdentifier") as? String ?? ""
        var picker = (sheet || dialog || WindowFocus.identifiesOpenPanel(rootID)) && isOpenPanel(root, pid: pid)
        // AXSheets may expose a separate CGWindow or share the parent's ID.
        for _ in 0..<2 {
            let sheets = attribute(panel, "AXSheets") as? [AXUIElement] ?? []
            guard let child = sheets.first else { break }
            guard sheets.count == 1, belongs(child, to: pid),
                  attribute(child, "AXRole") as? String == "AXSheet" else { return nil }
            if let childID = verifiedID(child), childID != id {
                owner = owner ?? id
                id = childID
            }
            sheet = true
            panel = child
            picker = picker || isOpenPanel(child, pid: pid)
        }
        if let fieldID, fieldID != id && !(sheet && fieldID == primaryID) { return nil }
        var receiver = fieldID == id ? field : nil
        // Custom editors can omit AXWindow but still expose an unbroken AXParent
        // chain to the exact verified window. Do not accept an app-wide element.
        if sheet || (fieldID == nil && field != nil) {
            receiver = nil
            var node = field
            for _ in 0..<16 {
                guard let current = node, belongs(current, to: pid) else { break }
                if CFEqual(current, panel) { receiver = field; break }
                node = related(current, "AXParent")
            }
        }
        var search = false
        if let receiver, !sheet, !dialog {
            search = WindowFocus.isSearch(attribute(receiver, "AXRole") as? String,
                attribute(receiver, "AXSubrole") as? String, attribute(receiver, "AXPlaceholderValue") as? String)
        }
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return nil }
        return (WindowFocus(id: id, owner: owner, role: sheet ? "sheet" : (dialog ? "dialog" : "window"),
                            source: primaryID == nil ? "axElement" : "axWindow", search: search, picker: picker), receiver, panel)
    }

    @discardableResult
    private func checkFront(_ target: TargetInfo) throws -> (focus: WindowFocus, receiver: AXUIElement?, panel: AXUIElement) {
        try overlay.checkInput()
        var current = focusedWindow(target.pid)
        if current == nil, NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid {
            Thread.sleep(forTimeInterval: 0.04)
            current = focusedWindow(target.pid)
        }
        guard let current, current.focus.matches(target) else { throw fail("focus", "目标窗口或输入焦点已变化") }
        _ = try checkedIdentity(target)
        try overlay.checkInput()
        return current
    }

    func listWindows(pid: Int? = nil) async throws -> [[String: Any]] {
        let applications: [ServiceApplicationInfo]
        if let pid {
            // A known target needs fresh AX state only for its owning process.
            guard pid > 0, let app = try? await self.apps.findApplication(identifier: "PID:\(pid)"),
                  Int(app.processIdentifier) == pid else { return [] }
            applications = [app]
        } else {
            let output = try await self.apps.listApplications()
            applications = output.data.applications.filter { $0.windowCount > 0 }
        }
        var rows: [[String: Any]] = []
        for app in applications {
            guard app.processIdentifier > 0, app.processIdentifier != getpid() else { continue }
            guard let listed = try? await self.apps.listWindows(for: "PID:\(app.processIdentifier)", timeout: nil)
            else { continue }
            let candidates = ObservationTargetResolver.filteredWindows(from: listed.data.windows, mode: .list)
            let preferred = try? DesktopTargetPlanning.WindowCandidateSelector.select(
                candidates: candidates,
                selector: nil,
                policy: .preferredMutationWindow(.general),
                expectedOwner: app.processIdentity)
            let listedIDs = Set(candidates.map(\.windowID))
            var focused = focusedWindow(app.processIdentifier)?.focus
            if focused == nil, app.isActive {
                try await Task.sleep(for: .milliseconds(40))
                focused = focusedWindow(app.processIdentifier)?.focus
            }
            for window in listed.data.windows {
                guard window.windowID > 0, window.bounds.width >= 1, window.bounds.height >= 1 else { continue }
                let foreground = focused?.id == window.windowID
                // Keep live dialogs and minimized windows available for recovery.
                guard foreground || window.isMinimized || listedIDs.contains(window.windowID)
                else { continue }
                guard let path = app.bundlePath ?? app.executablePath, !path.isEmpty else { continue }
                var row: [String: Any] = [
                    "windowId": window.windowID,
                    "pid": Int(app.processIdentifier),
                    "processStartedAt": app.processStartIdentity.map(String.init) ?? "0",
                    "app": app.name,
                    "path": path,
                    "bundleId": app.bundleIdentifier ?? "",
                    "title": window.title,
                    "bounds": boundsDictionary(window.bounds),
                    "foreground": foreground,
                    "mainWindow": window.isMainWindow,
                    "preferredWindow": preferred?.windowID == window.windowID,
                    "ownerWindowId": foreground ? (focused?.owner ?? 0) : 0,
                    "minimized": window.isMinimized,
                    "onScreen": window.isOnScreen,
                ]
                if foreground, let focused {
                    row["windowRole"] = focused.role
                    row["focusSource"] = focused.source
                    row["focusedSearch"] = focused.search
                    row["filePicker"] = focused.picker
                }
                rows.append(row)
            }
        }
        return rows
    }

    func makeObservation(_ params: [String: Any], includeImage: Bool) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let observed = try await observeWindow(target, params, mode: includeImage ? .accessibilityAndOCR : .accessibility)
        guard let detection = observed.elements else { throw fail("not_found", "缺少窗口观察") }
        let snapshotId = detection.snapshotId
        let capture = observed.capture
        let width = max(0, Int(capture.metadata.size.width.rounded()))
        let height = max(0, Int(capture.metadata.size.height.rounded()))
        var meta: [String: Any] = [
            "ok": true,
            "snapshotId": snapshotId,
            "windowObservation": target.windowObservation,
            "elements": detection.elements.all.map { self.elementPayload($0) },
            "truncated": detection.metadata.truncationInfo?.isTruncated ?? false,
            "truncation": Self.truncation(detection.metadata.truncationInfo),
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
        let capture = try await observeWindow(target, params, mode: .none).capture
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
        // Prefer the native Retina image for small labels. Bound peak memory
        // and keep the existing logical scale for screenshots delivered to a model.
        let native = !includeImage && target.bounds.width * target.bounds.height <= 2_500_000
        let capture = try await observeWindow(target, params, mode: .none, scale: native ? .native : .logical1x).capture
        let result = try await self.recognize(capture)
        let query = anyString(params["query"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let matched = Self.ocrLines(result, bounds: target.bounds, query: query)
        let meta: [String: Any] = [
            "ok": true,
            "windowObservation": target.windowObservation,
            "text": matched.map { anyString($0["text"]) ?? "" }.joined(separator: "\n"),
            "lines": matched,
            "lineCount": result.observations.count,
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

    private func recognize(_ capture: CaptureResult) async throws -> OCRTextResult {
        guard let result = try? await self.ocrService.recognizeText(in: capture.imageData, timeoutSeconds: 8)
        else { throw fail("ocr", "文字识别不可用") }
        return result
    }

    private nonisolated static func ocrLines(
        _ result: OCRTextResult, bounds: CGRect, query: String
    ) -> [[String: Any]] {
        result.observations.compactMap { observation in
            guard query.isEmpty || observation.text.localizedCaseInsensitiveContains(query) else { return nil }
            let box = observation.boundingBox
            let rect = CGRect(
                x: bounds.minX + box.minX * bounds.width,
                y: bounds.minY + (1 - box.maxY) * bounds.height,
                width: box.width * bounds.width,
                height: box.height * bounds.height)
            return [
                "text": observation.text,
                "confidence": Double(observation.confidence),
                "bounds": boundsDictionary(rect),
                "center": ["x": Int(rect.midX.rounded()), "y": Int(rect.midY.rounded())],
                "coordinateSpace": "screen",
            ]
        }
    }

    nonisolated static func ocrFallback(
        _ result: OCRTextResult, bounds: CGRect, query: String, limit: Int, controlType: String
    ) -> [String: Any] {
        let lines = self.ocrLines(result, bounds: bounds, query: query)
        let matches = Array(lines.prefix(limit))
        let evidence: [String: Any] = [
            "text": matches.compactMap { $0["text"] as? String }.joined(separator: "\n"),
            "lines": matches, "source": "ocr", "complete": result.isComplete,
        ]
        // Text alone cannot establish a control role or an actionable AX element ID.
        guard controlType.isEmpty else { return ["ocr": evidence] }
        return ["ocr": evidence, "source": "ocr", "matches": matches,
                "count": lines.count, "complete": result.isComplete]
    }

    func find(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let query = (anyString(params["query"]) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { throw fail("invalid", "query 不能为空") }
        let allowOCR = anyBool(params["ocrFallback"]) ?? true
        let observed = try await observeWindow(target, params, mode: allowOCR ? .accessibilityAndOCR : .accessibility)
        guard let detection = observed.elements else { throw fail("not_found", "缺少窗口观察") }
        let snapshotId = detection.snapshotId
        let controlType = (anyString(params["controlType"]) ?? "").lowercased()
        let needle = query.lowercased()
        let matches = detection.elements.all.filter { element in
            let attributes = element.attributes
            if attributes["source"] == "ocr" { return false }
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
        let limit = min(200, max(1, anyInt(params["maxResults"]) ?? 25))
        var meta: [String: Any] = [
            "ok": true,
            "windowObservation": target.windowObservation,
            "snapshotId": snapshotId,
            "query": query,
            "matches": matches.prefix(limit).map { self.elementPayload($0) },
            "count": matches.count,
            "truncated": detection.metadata.truncationInfo?.isTruncated ?? false,
            "truncation": Self.truncation(detection.metadata.truncationInfo),
            "source": "ax",
        ]
        if matches.isEmpty, allowOCR, let result = observed.ocr {
            meta.merge(Self.ocrFallback(result, bounds: target.bounds, query: query,
                                        limit: limit, controlType: controlType)) { _, new in new }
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

    private func inspectTarget(_ target: TargetInfo) async throws -> ElementDetectionResult {
        var detection = try await self.automation.inspectAccessibilityTree(windowContext: self.windowContext(target))
        if detection.metadata.truncationInfo?.isTruncated == true {
            detection = try await self.automation.inspectAccessibilityTree(
                windowContext: self.windowContext(target, maxDepth: 20, maxNodes: 5000))
        }
        guard detection.metadata.truncationInfo?.isTruncated != true else {
            throw fail("window_check", "保护检查未完成")
        }
        return detection
    }

    private func hasSecureField(_ detection: ElementDetectionResult) -> Bool {
        detection.elements.all.contains { element in
            let attributes = element.attributes
            return attributes["role"] == "AXSecureTextField" ||
                attributes["subrole"] == "AXSecureTextField" ||
                attributes["isPassword"] == "true" ||
                attributes["secure"] == "true"
        }
    }

    func hasProtectedContent(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let secure: Bool
        do { secure = hasSecureField(try await inspectTarget(target)) }
        catch { throw fail("window_check", "无法核验窗口控件，请手动置前后重新观察") }
        return contentBlocks([
            "ok": true,
            "protected": secure,
            "windowObservation": target.windowObservation,
        ])
    }

    // A sheet can share its parent's CGWindowID. Verify the actual AX hit,
    // not just a matching PID or a point within the parent's rectangle.
    private func sheetContainsHit(_ point: CGPoint, target: TargetInfo, panel: AXUIElement) -> Bool {
        let app = AXUIElementCreateApplication(target.pid)
        AXUIElementSetMessagingTimeout(app, 0.2)
        var node: AXUIElement?
        guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &node) == .success
        else { return false }
        for _ in 0..<16 {
            guard let hit = node, belongs(hit, to: target.pid),
                  attribute(hit, "AXProtectedContent") as? Bool != true,
                  attribute(hit, "AXRole") as? String != "AXSecureTextField",
                  attribute(hit, "AXSubrole") as? String != "AXSecureTextField" else { return false }
            if CFEqual(hit, panel) { return true }
            node = related(hit, "AXParent")
        }
        return false
    }

    private func checkHit(_ point: CGPoint, target: TargetInfo, sheet: AXUIElement?) throws {
        let current = try checkFront(target)
        var verified = false
        if let sheet, CFEqual(sheet, current.panel), sheetContainsHit(point, target: target, panel: sheet) {
            let latest = try checkFront(target)
            verified = CFEqual(sheet, latest.panel)
        }
        let location = try overlay.checkPoint(point)
        // A front-to-back rectangle scan also finds click-through overlays and
        // transparent corners. Use Quartz for live identity and geometry only.
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                  kCGNullWindowID) as? [[String: Any]],
              let window = windows.first(where: { anyInt($0[kCGWindowNumber as String]) == target.windowId }),
              let pid = anyInt(window[kCGWindowOwnerPID as String]),
              let raw = window[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: raw as CFDictionary)
        else { throw fail("hit_missing", "无法验证目标窗口") }
        let hit = NSWindow.windowNumber(at: location, belowWindowWithWindowNumber: 0)
        if let reason = target.hitFailure(point, mouseWindow: hit, ownerPID: pid, bounds: bounds, sheetVerified: verified) {
            throw fail(reason, "点击位置已被遮挡或窗口已变化")
        }
        try overlay.checkInput()
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid
        else { throw fail("focus", "目标已失去焦点") }
    }

    private func foregroundClick(_ point: CGPoint, target: TargetInfo, type: ClickType) throws {
        let sheet = target.windowRole == "sheet" ? try checkFront(target).panel : nil
        let button: CGMouseButton = type == .right ? .right : (type == .middle ? .center : .left)
        let press: CGEventType = type == .right ? .rightMouseDown : (type == .middle ? .otherMouseDown : .leftMouseDown)
        let release: CGEventType = type == .right ? .rightMouseUp : (type == .middle ? .otherMouseUp : .leftMouseUp)
        for count in 1...(type == .double ? 2 : 1) {
            do {
                guard let down = CGEvent(mouseEventSource: nil, mouseType: press, mouseCursorPosition: point, mouseButton: button),
                      let up = CGEvent(mouseEventSource: nil, mouseType: release, mouseCursorPosition: point, mouseButton: button)
                else { throw fail("not_dispatched", "无法生成鼠标事件") }
                for event in [down, up] {
                    event.flags = []
                    event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
                }
                try checkHit(point, target: target, sheet: sheet)
                down.post(tap: .cghidEventTap)
                up.post(tap: .cghidEventTap)
            } catch {
                if count > 1 { throw fail("input_unknown", "双击已部分派发") }
                throw error
            }
        }
    }

    func click(_ params: [String: Any], type: ClickType) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let elementId = anyString(params["elementId"]) ?? ""
        let clickTarget: ClickTarget
        if !elementId.isEmpty {
            clickTarget = .elementId(elementId)
        } else if let x = anyInt(params["x"]), let y = anyInt(params["y"]) {
            let point = CGPoint(x: Double(x), y: Double(y))
            if target.usesForegroundClick {
                try foregroundClick(point, target: target, type: type)
                return actionContent(try actionReceipt(.dispatchedUnverified(
                    delivery: .init(mechanism: .globalEvents, mode: .foreground), evidence: .deliveryAccepted)))
            }
            try checkHit(point, target: target, sheet: nil)
            clickTarget = .coordinates(point)
        } else {
            throw fail("invalid", "需要 elementId 或坐标 x/y")
        }
        let identity = try checkedIdentity(target)
        let result = try await self.automation.clickWithOutcome(target: clickTarget, clickType: type, snapshotId: self.observation?.id,
            expectedWindowIdentity: identity, expectedWindowBounds: identity.capturedBounds ?? target.bounds)
        return actionContent(try actionReceipt(result.outcome))
    }

    func move(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        guard let x = anyInt(params["x"]), let y = anyInt(params["y"]) else {
            throw fail("invalid", "需要坐标 x/y")
        }
        _ = target
        let result = try await self.automation.moveMouseWithOutcome(
            to: CGPoint(x: Double(x), y: Double(y)),
            duration: 0,
            steps: 1,
            profile: .linear)
        return actionContent(try actionReceipt(result.outcome))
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
        let result = try await self.automation.dragWithOutcome(request)
        return actionContent(try actionReceipt(result.outcome))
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
        // A screenshot has no AX snapshot ID. Peekaboo background scrolling
        // needs a fresh exact-window receipt even for a coordinate target.
        if observation == nil, elementId.isEmpty {
            do {
                _ = try await observeWindow(target, params, mode: .accessibility)
            } catch {
                throw fail("not_dispatched", "滚动前无法获取当前窗口的控件快照")
            }
            try checkFront(target)
        }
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
            let result = try await self.automation.scrollWithOutcome(request)
            return actionContent(try actionReceipt(result.outcome))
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
            let result = try await self.automation.scrollWithOutcome(request)
            return actionContent(try actionReceipt(result.outcome))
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
            let result = try await self.automation.scrollWithOutcome(request)
            return actionContent(try actionReceipt(result.outcome))
        } else {
            throw fail("invalid", "滚动需要元素、坐标或先观察窗口")
        }
    }

    private func checkProtectedFocus(_ target: TargetInfo) throws {
        // A secure field may lack AXWindow and therefore be absent from the
        // verified receiver. Inspect the raw focus for denial only.
        let app = AXUIElementCreateApplication(target.pid)
        if let field = related(app, "AXFocusedUIElement"),
           attribute(field, "AXRole") as? String == "AXSecureTextField" ||
           attribute(field, "AXSubrole") as? String == "AXSecureTextField" ||
           attribute(field, "AXProtectedContent") as? Bool == true {
            throw fail("protected", "目标含受保护内容")
        }
    }

    private func keyboardIdentity(_ target: TargetInfo) async throws
        -> (WindowMutationIdentity, WindowFocus, AXUIElement?, ElementDetectionResult) {
        let tree: ElementDetectionResult
        do { tree = try await inspectTarget(target) }
        catch { throw fail("not_dispatched", "无法验证受保护内容") }
        if hasSecureField(tree) { throw fail("protected", "目标含受保护内容") }
        try checkProtectedFocus(target)
        let identity = try self.checkedIdentity(target)
        let (focus, receiver, _) = try self.checkFront(target)
        if let receiver, attribute(receiver, "AXRole") as? String == "AXSecureTextField" ||
            attribute(receiver, "AXSubrole") as? String == "AXSecureTextField" {
            throw fail("protected", "目标含受保护内容")
        }
        return (identity, focus, receiver, tree)
    }

    private func verifyReceiver(_ field: AXUIElement, target: TargetInfo) throws {
        guard let current = try checkFront(target).receiver, CFEqual(field, current),
              attribute(current, "AXSubrole") as? String != "AXSecureTextField",
              attribute(current, "AXRole") as? String != "AXSecureTextField",
              NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid
        else { throw fail("focus", "输入控件已变化，请重新观察") }
    }

    private func textReceiver(_ field: AXUIElement) -> Bool {
        guard let role = attribute(field, "AXRole") as? String,
              attribute(field, "AXProtectedContent") as? Bool != true,
              attribute(field, "AXSubrole") as? String != "AXSecureTextField" else { return false }
        let enabled = attribute(field, "AXEnabled") as? Bool
        if WindowFocus.canEdit(role: role, enabled: enabled, focused: false, writableSelection: false) { return true }
        guard attribute(field, "AXFocused") as? Bool == true,
              attribute(field, "AXSelectedTextRange") != nil else { return false }
        var writable = DarwinBoolean(false)
        let settable = AXUIElementIsAttributeSettable(field, "AXSelectedText" as CFString, &writable)
        return WindowFocus.canEdit(role: role, enabled: enabled, focused: true,
                                   writableSelection: settable == .success && writable.boolValue)
    }

    // Peekaboo's parent-window keyboard path rejects attached sheets and missing
    // AXFocusedWindow. Choose a verified AX receiver BEFORE any dispatch, never retry.
    private func insertText(_ text: String, field: AXUIElement, target: TargetInfo) throws {
        guard textReceiver(field) else { throw fail("focus", "请先聚焦可编辑文本框") }
        var writable = DarwinBoolean(false)
        var key = "AXSelectedText"
        if AXUIElementIsAttributeSettable(field, key as CFString, &writable) != .success || !writable.boolValue {
            key = "AXValue"
            guard attribute(field, key) as? String == "",
                  AXUIElementIsAttributeSettable(field, key as CFString, &writable) == .success, writable.boolValue
            else { throw fail("focus", "未验证可编辑文本选区，请重新观察") }
        }
        try verifyReceiver(field, target: target)
        guard AXUIElementSetAttributeValue(field, key as CFString, text as CFString) == .success
        else { throw fail("input_unknown", "输入结果未确认，请重新观察，勿重复输入") }
    }

    private func foregroundKey(_ code: CGKeyCode, flags: CGEventFlags, text: String? = nil,
                               target: TargetInfo, field: AXUIElement?) throws {
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
        else { throw fail("not_dispatched", "无法生成按键") }
        for event in [down, up] {
            event.flags = flags
            if let text {
                let units = Array(text.utf16)
                event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            }
        }
        try checkProtectedFocus(target)
        if let field {
            try verifyReceiver(field, target: target)
            if text != nil, !textReceiver(field) { throw fail("focus", "输入控件已变化") }
        } else {
            // Only Find may be sent without a text receiver. A newly focused
            // field could be a password prompt, so refuse any change here.
            let current = try checkFront(target)
            guard text == nil, code == 3, flags == .maskCommand, current.receiver == nil,
                  current.focus.canFind(["cmd", "f"]) else { throw fail("focus", "焦点已变化") }
        }
        try overlay.checkInput()
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid
        else { throw fail("focus", "目标已失去焦点") }
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }

    private func dispatchPanelOrTextKey(_ keys: [String], target: TargetInfo, field: AXUIElement?,
                                        navigationPanel: AXUIElement? = nil) throws {
        let code: CGKeyCode
        let flags: CGEventFlags
        if navigationPanel != nil, keys.sorted() == ["cmd", "g", "shift"] {
            code = 5
            flags = [.maskCommand, .maskShift]
        } else if keys == ["return"], let field, target.filePicker || textReceiver(field) {
            code = 36
            flags = []
        } else if target.filePicker, keys == ["escape"] || keys == ["esc"] {
            code = 53
            flags = []
        } else {
            throw fail("focus", "当前焦点不支持该按键")
        }
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
        else { throw fail("not_dispatched", "无法生成按键") }
        down.flags = flags
        up.flags = flags
        if let navigationPanel {
            try checkProtectedFocus(target)
            let current = try checkFront(target)
            guard CFEqual(navigationPanel, current.panel) else { throw fail("focus", "弹窗已变化") }
        } else if let field {
            try verifyReceiver(field, target: target)
        } else { throw fail("focus", "未验证按键接收控件") }
        down.postToPid(target.pid)
        up.postToPid(target.pid)
    }

    func typeText(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        guard let text = anyString(params["text"]), !text.isEmpty else {
            throw fail("invalid", "text 不能为空")
        }
        let (identity, focus, receiver, tree) = try await keyboardIdentity(target)
        let before = receiver.flatMap { attribute($0, "AXValue") as? String }
        var fields: [String: Any] = [:]
        // Decide once, before delivery. Never repeat a possibly dispatched input.
        if focus.role == "window", focus.owner == nil, !focus.picker,
           let context = tree.metadata.windowContext,
           let focused = try? FocusedElementReceiptResolver.uniqueReceipt(elements: tree.elements.all, context: context),
           focused.processIdentifier == target.pid, focused.windowID == target.windowId,
           let bounds = identity.capturedBounds, target.matchesBounds(bounds),
           ["AXTextField", "AXSearchField", "AXTextArea", "AXComboBox"].contains(focused.role) {
            let destination = ExactWindowKeyboardTarget(
                windowIdentity: identity, windowBounds: bounds, focusedElement: focused)
            if let receiver { try verifyReceiver(receiver, target: target) }
            try checkFront(target)
            let result = try await automation.typeActionsWithOutcome(
                [.text(text)], cadence: .fixed(milliseconds: 0), snapshotId: nil, target: destination)
            fields = try actionReceipt(result.outcome)
        } else {
            // Sheets and custom editors may not expose a standard AX focus receipt.
            guard let field = receiver, textReceiver(field) else { throw fail("no_text_receiver", "未验证输入控件") }
            if focus.role == "window", focus.owner == nil, !focus.picker, text.utf16.count <= 20,
               text.rangeOfCharacter(from: .controlCharacters) == nil {
                try foregroundKey(0, flags: [], text: text, target: target, field: field)
            } else {
                try insertText(text, field: field, target: target)
            }
        }
        // Input has already been dispatched. Losing focus now is not a retryable refusal.
        if let field = receiver, before != nil {
            for attempt in 0..<3 {
                if attempt > 0 { try? await Task.sleep(for: .milliseconds(45)) }
                do { try verifyReceiver(field, target: target) }
                catch { break }
                if WindowFocus.inserted(text, before: before, after: attribute(field, "AXValue") as? String) {
                    fields["verified"] = true
                    fields["verification"] = "observed"
                    return actionContent(fields)
                }
            }
        }
        fields["verification"] = "unconfirmed"
        return actionContent(fields)
    }

    func keypress(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try self.requireTarget(params)
        let keys = array(params["keys"]).compactMap { anyString($0) }
        guard !keys.isEmpty, params["thenKeys"] == nil else { throw fail("invalid", "每次仅支持一组按键") }
        let (identity, focus, field, _) = try await self.keyboardIdentity(target)
        if focus.source == "axElement", focus.canFind(keys), !target.requireSearchFocus {
            try foregroundKey(3, flags: .maskCommand, target: target, field: field)
            return actionContent(["chordsSent": 1])
        }
        if focus.canNavigateToFolder(keys, prepared: anyBool(params["attachmentNavigation"]) == true) {
            let panel = try checkFront(target).panel
            try dispatchPanelOrTextKey(keys.map(chordKey), target: target, field: nil, navigationPanel: panel)
            return actionContent(["chordsSent": 1])
        }
        if focus.picker || target.requireSearchFocus || (focus.source == "axElement" && keys.map(chordKey) == ["return"]) {
            guard let field else { throw fail("focus", "未验证按键接收控件") }
            try dispatchPanelOrTextKey(keys.map(chordKey), target: target, field: field)
            return actionContent(["chordsSent": 1])
        }
        let result = try await self.automation.hotkeyWithOutcome(
            keys: keys.map(chordKey).joined(separator: ","),
            holdDuration: 40,
            expectedWindowIdentity: identity,
            expectedWindowBounds: identity.capturedBounds ?? target.bounds)
        return actionContent(try actionReceipt(result.outcome, ["chordsSent": 1]))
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
        let result = try await self.automation.focusExactElementWithOutcome(
            target: .elementId(elementId),
            snapshotId: snapshotId,
            expectedWindowIdentity: identity,
            expectedWindowBounds: windowBounds)
        return actionContent(try actionReceipt(result.outcome))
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
        let result = try await self.automation.performActionWithOutcome(
            target: elementId,
            actionName: actionName,
            snapshotId: snapshotId)
        return actionContent(try actionReceipt(result.outcome))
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
        let result = try await self.automation.setValueWithOutcome(
            target: elementId,
            value: .string(value),
            snapshotId: snapshotId)
        return actionContent(try actionReceipt(result.outcome))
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
        _ = try checkedIdentity(target)
        guard let running = NSRunningApplication(processIdentifier: target.pid),
              !running.isTerminated, let bundle = running.bundleURL,
              bundle.resolvingSymlinksInPath().path == URL(fileURLWithPath: target.path).resolvingSymlinksInPath().path
        else { throw fail("not_found", "目标应用已变化") }

        var phase = "app"
        var space = "not_requested"
        do {
            if NSWorkspace.shared.frontmostApplication?.processIdentifier != target.pid {
                try overlay.checkInput()
                let identity = try checkedIdentity(target)
                try await self.apps.activateApplication(request: ApplicationActivationRequest(
                    identifier: "PID:\(target.pid)", expectedIdentity: identity.processIdentity))
            }
            // The window focus service preflights AX before switching Spaces.
            // Off-screen windows may have no AX handle until their Space is active.
            if anyBool(params["offScreen"]) == true {
                phase = "space"
                let spaces = SpaceManagementService()
                let id = CGWindowID(target.windowId)
                let memberships = spaces.getSpacesForWindow(windowID: id)
                if memberships.isEmpty {
                    space = "unavailable"
                } else if memberships.contains(where: { $0.isActive }) {
                    space = "already_active"
                } else {
                    try overlay.checkInput()
                    let identity = try checkedIdentity(target)
                    space = "switch_requested"
                    _ = try await spaces.switchToWindowSpaceResult(windowID: id, expectedIdentity: identity)
                    _ = try checkedIdentity(target)
                    guard spaces.getSpacesForWindow(windowID: id).contains(where: { $0.isActive }) else {
                        throw ActivationFailure(phase: phase, space: "unconfirmed", failure: nil)
                    }
                    space = "verified"
                }
            }
            phase = "window"
            if focusedWindow(target.pid)?.focus.id != target.windowId {
                try overlay.checkInput()
                let identity = try checkedIdentity(target)
                _ = try await self.windows.focusWindowActionResult(target: windowTarget, expectedIdentity: identity)
            }
        } catch let error as ActivationFailure {
            throw error
        } catch let error as HelperError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw ActivationFailure(phase: phase, space: space, failure: error as? DesktopActionFailure)
        }
        try overlay.checkInput()
        _ = try checkedIdentity(target)
        // Node polls the exact pid, process generation and window after this
        // request. A native acknowledgement alone never grants input.
        guard focusedWindow(target.pid)?.focus.id == target.windowId else {
            throw ActivationFailure(phase: "readback", space: space, failure: nil)
        }
        return actionContent(["activated": true, "receipt": ["activationPhase": "readback", "spaceState": space]])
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

    nonisolated static func attachmentRequest(_ target: TargetInfo, path: String) throws -> DialogFileExecutionRequest {
        guard target.filePicker, path.hasPrefix("/"), !path.contains("/../") else {
            throw fail("not_dispatched", "只允许在已核验面板选择本次准备的文件")
        }
        let parent = target.owner > 0 ? target.owner : target.windowId
        return try DialogFileExecutionRequest(
            target: DialogTargetSelector(processIdentifier: target.pid, windowID: parent),
            path: path, actionButton: "default",
            focus: DialogForegroundFocusPolicy(autoFocus: false, retryCount: 1))
    }

    private func selectAttachment(_ params: [String: Any]) async throws -> [String: Any] {
        let target = try requireTarget(params)
        guard let path = anyString(params["path"]), target.filePicker,
              URL(fileURLWithPath: path).resolvingSymlinksInPath().path == path,
              FileManager.default.isReadableFile(atPath: path)
        else { throw fail("not_dispatched", "文件或文件面板不可用") }
        let request = try Self.attachmentRequest(target, path: path)
        let panel = try checkFront(target).panel
        try checkProtectedFocus(target)
        let dialogs = DialogService(applicationService: apps)
        let result: DialogActionResult
        do {
            result = try await dialogs.openPreparedAttachment(request) { [self] in
                try checkProtectedFocus(target)
                let live = try checkFront(target)
                guard CFEqual(panel, live.panel), isOpenPanel(live.panel, pid: target.pid) else {
                    throw fail("focus", "文件面板已变化")
                }
            }
        } catch let failure as DesktopActionFailure {
            throw PickerFailure(failure: failure, phase: dialogs.pickerPhase)
        }
        guard result.success, result.details["selected_file"] == path,
              let identity = result.targetWindowIdentity,
              identity.windowID == request.target.windowID,
              identity.ownerProcessIdentifier == target.pid,
              String(identity.ownerProcessStartIdentity) == target.startedAt
        else { throw fail("input_unknown", "文件选择回执未核实") }
        let route = result.details["path_navigation_method"] == "selected_file_url" ? "file_url" : "go_to_folder"
        return actionContent(try actionReceipt(result.outcome, [
            "fileSelected": true, "action": "select_attachment", "pickerAction": route,
        ]))
    }

    func handle(op: String, params: [String: Any]) async throws -> [String: Any] {
        var params = params
        // A mutation consumes the element tokens, including on partial failure.
        defer {
            if ["select_attachment", "click", "double_click", "drag", "scroll", "type_text", "keypress", "focus",
                "invoke", "set_value"].contains(op) { self.observation = nil }
        }
        if params["windowId"] != nil {
            let target = try self.requireTarget(params)
            if let previous = self.observation, !previous.matches(target) {
                self.observation = nil
            }
            if op != "activate_window" { _ = try self.checkedIdentity(target) }
            if ["select_attachment", "click", "double_click", "move", "drag", "scroll", "type_text", "keypress", "focus",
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
            return contentBlocks(["windows": try await self.listWindows(pid: anyInt(params["pid"]))])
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
        case "select_attachment":
            return try await self.selectAttachment(params)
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
            let code: String
            let picker = error as? PickerFailure
            let activation = error as? ActivationFailure
            let actionFailure = activation?.failure ?? picker?.failure ?? (error as? DesktopActionFailure)
            if activation != nil {
                code = "activation"
            } else if let refusal = error as? HelperError {
                code = refusal.code
            } else if let failure = actionFailure {
                code = failure.outcome.dispatchState.mutationDispatched ? "input_unknown" : "not_dispatched"
            } else if ["select_attachment", "click", "double_click", "keypress", "type_text"].contains(op) {
                code = "input_unknown"
            } else {
                code = "failed"
            }
            var detail: [String: Any] = ["code": code]
            if actionFailure != nil || activation != nil {
                var receipt = actionFailure.map { engineReceipt($0.outcome) } ?? [:]
                receipt["pickerPhase"] = picker?.phase
                receipt["activationPhase"] = activation?.phase
                receipt["spaceState"] = activation?.space
                detail["receipt"] = receipt
            }
            writeFrame(["id": id, "ok": false, "error": detail])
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
