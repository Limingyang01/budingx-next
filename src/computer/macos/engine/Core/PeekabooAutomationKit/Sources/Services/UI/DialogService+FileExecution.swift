import ApplicationServices
import AXorcist
import Foundation
import PeekabooFoundation

@MainActor
extension DialogService {
    @MainActor
    final class FileExecution {
        let request: DialogFileExecutionRequest
        let window: Element
        let selectorEvidence: ResolvedDialogTargetEvidence
        var resolution: FileDialogElementResolution
        var directFileRow: DirectFileRow?

        init(request: DialogFileExecutionRequest, resolution: FileDialogElementResolution) throws {
            guard let window = resolution.window, let evidence = resolution.resolvedTarget,
                  evidence.target == resolution.target, evidence.matches(request.target)
            else {
                throw DesktopActionFailure.preDispatchRefusal(
                    reason: .targetUnavailable,
                    message: "File dialog has no complete parent and selector plan.",
                    hint: "List the dialog before retrying.")
            }
            self.request = request
            self.window = window
            self.selectorEvidence = evidence
            self.resolution = resolution
        }

        var target: UIAutomationTarget.ExactWindow {
            self.resolution.target
        }

        func resolvedTarget() throws -> ResolvedDialogTargetEvidence {
            let identity = self.target.identity
            let original = self.selectorEvidence
            guard original.target.identity.windowID == identity.windowID,
                  original.target.identity.processIdentity == identity.processIdentity
            else { throw DesktopSelectedLeafEvidenceError.invalidEvidence }
            // Selector labels belong to planning time; expansion only refreshes the same window's geometry.
            let proofs = original.selectorResolutionProofs?.map { $0.selecting(windowIdentity: identity) }
            let application = ServiceApplicationInfo(
                processIdentifier: identity.ownerProcessIdentifier,
                processStartIdentity: identity.ownerProcessStartIdentity,
                bundleIdentifier: original.applicationBundleIdentifier,
                name: original.applicationName,
                bundlePath: original.applicationBundlePath,
                executablePath: original.applicationExecutablePath,
                activationPolicy: original.applicationActivationPolicy,
                selectorResolutionProofs: proofs?.filter { $0.scope == .application })
            let window = ServiceWindowInfo(
                windowID: identity.windowID,
                title: original.windowTitle,
                bounds: self.target.bounds,
                index: original.windowIndex,
                mutationIdentity: identity)
            return try ResolvedDialogTargetEvidence(
                target: self.target,
                application: application,
                window: window,
                windowResolutionProof: proofs?.first(where: { $0.scope == .window }))
        }
    }

    func refreshFileExecution(
        _ execution: FileExecution,
        allowExpansion: Bool = false) async throws -> FileDialogElementResolution
    {
        let retained = execution.resolution
        let current = try await self.resolveFileDialogElementResolution(target: DialogTargetSelector(
            processIdentifier: retained.target.identity.ownerProcessIdentifier,
            windowID: retained.target.identity.windowID), revalidate: false)
        guard let window = current.window, Self.sameElement(window, execution.window) else {
            throw self.targetUnavailable("The file dialog parent changed during execution.")
        }
        _ = try Self.fileDialogTargetAfterNavigation(
            current.target,
            retained: retained.target,
            disposition: allowExpansion ? .refreshAfterExpansion : .unchanged)
        if !Self.sameElement(current.element, retained.element) {
            throw self.targetUnavailable("The retained file panel changed before dispatch.")
        }
        execution.resolution = current
        return current
    }

    func focusFileExecution(_ execution: FileExecution) async throws -> DesktopActionOutcome {
        let resolution = execution.resolution
        let policy = execution.request.focus
        var sequence = DesktopActionSequenceAccumulator()
        do {
            try Task.checkCancellation()
            if policy.autoFocus {
                try await self.focusService.focusFileDialogWindowWithOwnedLane(
                    target: resolution.target,
                    window: execution.window,
                    dialog: resolution.element,
                    options: .init(
                        timeout: policy.timeout,
                        retryCount: policy.retryCount,
                        switchSpace: policy.switchSpace,
                        bringToCurrentSpace: policy.bringToCurrentSpace),
                    onDispatch: { sequence.record($0.sequenceStep) })
            } else {
                try await self.focusService.requireFileDialogWindowFocusWithOwnedLane(
                    target: resolution.target,
                    window: execution.window,
                    dialog: resolution.element,
                    timeout: policy.timeout)
            }
            return FocusDispatchAccounting.verifiedFocusOutcome(sequence.successResolution())
        } catch {
            throw Self.preservingFileDialogFailure(error, after: sequence, target: resolution.target)
        }
    }

    func resolveFileDialogElementResolution(
        appName: String?,
        execution: FileExecution?,
        allowExpansion: Bool = false) async throws -> FileDialogElementResolution
    {
        if let execution {
            return try await self.refreshFileExecution(execution, allowExpansion: allowExpansion)
        }
        return try await self.resolveFileDialogElementResolution(appName: appName)
    }

    func ensureFileDialogFocus(
        dialog: Element,
        appName: String?,
        execution: FileExecution?) async throws -> DesktopActionOutcome?
    {
        if let execution {
            return try await self.focusFileExecution(execution)
        }
        return try await self.ensureDialogFocus(dialog: dialog, appName: appName)
    }

    func requireFileExecutionFocus(
        _ execution: FileExecution?,
        dialog: Element? = nil,
        field: Element? = nil) throws
    {
        try Task.checkCancellation()
        guard let execution else { return }
        try self.focusService.requireFileDialogDispatchFocus(
            target: execution.target,
            window: execution.window,
            dialog: dialog ?? execution.resolution.element,
            field: field)
    }

    func fileDialogControls(in dialog: Element, execution: FileExecution?, role: String) async throws -> [Element] {
        guard let execution else {
            return role == "AXButton" ? self.collectButtons(from: dialog) : self.collectTextFields(from: dialog)
        }
        let budget = try DialogOperationDeadline.resolve(operationName: "file dialog controls")
        var controls: [Element] = []
        _ = try await self.visitFileDialogTree(from: dialog, execution: execution, budget: budget) { element, node in
            if node.evidence.role == role || (role == "AXTextField" && node.evidence.role == "AXTextArea") {
                controls.append(element)
            }
            return .descend
        }
        return controls
    }

    struct FileNavigationSheet {
        let dialog: Element
        let field: Element
    }

    private enum FileNavigationSheetObservation {
        case ready(FileNavigationSheet)
        case pending(String)
        case refused(String)
    }

    func resolveFileNavigationSheet(
        _ execution: FileExecution,
        settleTimeout: Duration = .seconds(3),
        pollInterval: Duration = .milliseconds(50)) async throws -> FileNavigationSheet
    {
        let budget = try DialogOperationDeadline.resolve(operationName: "Go to Folder sheet discovery")
        let start = ContinuousClock.now
        let deadline = start.advanced(by: settleTimeout)
        var observations = 0
        defer {
            if observations > 1 {
                let elapsed = start.duration(to: .now).components
                let elapsedMilliseconds = elapsed.seconds * 1000 + elapsed.attoseconds / 1_000_000_000_000_000
                self.logger
                    .debug("Go to Folder sheet discovery: \(observations) observations in \(elapsedMilliseconds) ms")
            }
        }
        // macOS attaches Go to Folder asynchronously (~350 ms idle on macOS 27, later under load).
        while true {
            try budget.check()
            observations += 1
            let observation: FileNavigationSheetObservation
            do {
                observation = try await self.observeFileNavigationSheet(execution, budget: budget)
            } catch PeekabooError.accessibilityIncomplete(_) {
                // The parent tree can be rebuilt while the sheet animates in.
                // Only retry discovery, never the shortcut that opened it.
                self.pickerPhase = "sheet_read"
                observation = .pending("The file panel hierarchy was temporarily unreadable.")
            }
            switch observation {
            case let .ready(sheet):
                self.pickerPhase = "sheet_focus"
                // The sheet can appear before its field has keyboard focus.
                try await Self.waitForNavigationFocus(deadline: min(deadline, budget.deadline),
                                                      pollInterval: pollInterval) {
                    try self.requireFileNavigationSheet(sheet, execution: execution)
                }
                return sheet
            case let .refused(message):
                throw self.targetUnavailable(message)
            case let .pending(message):
                try budget.check()
                let now = ContinuousClock.now
                guard now < deadline else { throw self.targetUnavailable(message) }
                try await Task.sleep(for: min(pollInterval, now.duration(to: min(deadline, budget.deadline))))
                try budget.check()
                guard ContinuousClock.now < deadline else { throw self.targetUnavailable(message) }
            }
        }
    }

    static func waitForNavigationFocus(
        deadline: ContinuousClock.Instant,
        pollInterval: Duration,
        verify: () throws -> Void) async throws
    {
        repeat {
            try Task.checkCancellation()
            do {
                try verify()
                return
            } catch FocusError.focusVerificationFailed(_) {
                let now = ContinuousClock.now
                guard now < deadline else { break }
                try await Task.sleep(for: min(pollInterval, now.duration(to: deadline)))
            }
        } while ContinuousClock.now < deadline
        throw DesktopActionFailure.preDispatchRefusal(
            reason: .targetUnavailable, message: "Go to Folder field did not gain focus.")
    }

    // An attached dialog may own its own window ID and be absent from
    // AXChildren. Walk from the actual focused editor back to the pinned
    // panel, or to its single explicit AXSheets member.
    static func navigationDialog<Node: Hashable>(
        field: Node, panel: Node, attached: [Node],
        parent: (Node) -> Node?, owned: (Node) -> Bool, isSheet: (Node) -> Bool) -> Node?
    {
        guard attached.count <= 1, owned(field), owned(panel) else { return nil }
        var visited: Set<Node> = [field]
        var node = field
        var dialog: Node?
        for _ in 0..<24 {
            guard let next = parent(node), visited.insert(next).inserted, owned(next) else { return nil }
            if next == panel { return dialog }
            if isSheet(next) {
                guard dialog == nil else { return nil }
                if let explicit = attached.first { return explicit == next ? next : nil }
                dialog = next
            }
            node = next
        }
        return nil
    }

    static func fileDialogContains(_ child: Element, in root: Element) -> Bool {
        guard let pid = root.pid(), child.pid() == pid else { return false }
        var node = child
        var visited: Set<Element> = []
        for _ in 0..<24 {
            if Self.sameElement(node, root) { return true }
            guard visited.insert(node).inserted, let parent = node.parent(), parent.pid() == pid else { break }
            node = parent
        }
        return Self.rawElementPresence(child, in: root) == .present
    }

    private func focusedNavigationSheet(_ execution: FileExecution) -> FileNavigationSheet? {
        let pid = execution.target.identity.ownerProcessIdentifier
        let panel = execution.resolution.element
        let system = Element(AXUIElementCreateSystemWide())
        let application = Element(AXUIElementCreateApplication(pid))
        let global = try? system.withMessagingTimeout(0.1) { $0.focusedUIElement() }
        let local = try? application.withMessagingTimeout(0.1) { $0.focusedUIElement() }
        guard let field = global ?? local, field.pid() == pid,
              ["AXTextField", "AXTextArea", "AXComboBox"].contains(field.role() ?? ""),
              field.isEnabled() == true else { return nil }
        let attached = panel.sheets() ?? []
        let dialog = Self.navigationDialog(
            field: field, panel: panel, attached: attached,
            parent: { $0.parent() }, owned: { $0.pid() == pid },
            isSheet: { $0.role() == "AXSheet" || $0.subrole() == "AXSheet" })
        guard let dialog else { return nil }
        return FileNavigationSheet(dialog: dialog, field: field)
    }

    private func observeFileNavigationSheet(
        _ execution: FileExecution,
        budget: DialogOperationDeadline) async throws -> FileNavigationSheetObservation
    {
        let panel = execution.resolution.element
        self.pickerPhase = "sheet_discovery"
        if let focused = self.focusedNavigationSheet(execution) {
            return .ready(focused)
        }
        // Prefer the panel's explicit AXSheets relationship. Walking every
        // file row can fail when the underlying directory refreshes.
        let attached = try await self.discoveryReaders.panelElements(
            panel, "AXSheets", execution.target.identity.processIdentity, budget)
        guard attached.count <= 1 else {
            self.pickerPhase = "sheet_ambiguous"
            return .refused("The file panel has multiple attached sheets.")
        }
        var visited: Set<Element> = []
        var stack = attached.isEmpty ? [panel] : attached
        var sheets: [Element] = []
        while let element = stack.popLast() {
            try budget.check()
            guard visited.insert(element).inserted else { continue }
            let node = try await self.discoveryReaders.hierarchyNode(
                element, execution.target.identity.processIdentity, budget)
            if element != panel, DialogElementClassifier.isStructuralDialog(node.evidence) {
                sheets.append(element)
                continue
            }
            if element != panel, ["AXApplication", "AXWindow"].contains(node.evidence.role) {
                continue
            }
            stack.append(contentsOf: node.children.reversed())
        }
        guard sheets.count == 1, let sheet = sheets.first else {
            if sheets.count > 1 { self.pickerPhase = "sheet_ambiguous" }
            let message = "Go to Folder did not expose one sheet within the retained file panel."
            return sheets.isEmpty ? .pending(message) : .refused(message)
        }
        self.pickerPhase = "field_discovery"
        let fields = try await DialogOperationDeadline.$current.withValue(budget) {
            let editors = try await self.fileDialogControls(in: sheet, execution: execution, role: "AXTextField")
            if !editors.isEmpty { return editors.filter { $0.isEnabled() == true } }
            return try await self.fileDialogControls(in: sheet, execution: execution, role: "AXComboBox")
                .filter { $0.isEnabled() == true }
        }
        guard fields.count == 1, let field = fields.first else {
            let message = "Go to Folder did not expose one enabled text field."
            return fields.isEmpty ? .pending(message) : .refused(message)
        }
        return .ready(FileNavigationSheet(dialog: sheet, field: field))
    }

    func requireFileNavigationSheet(_ sheet: FileNavigationSheet, execution: FileExecution) throws {
        guard sheet.field.isEnabled() == true, sheet.field.subrole() != "AXSecureTextField",
              sheet.field.attribute(Attribute<Bool>("AXProtectedContent")) != true,
              !sheet.field.isSearchField() else {
            throw self.targetUnavailable("The navigation field is unavailable or protected.")
        }
        // The temporary sheet cannot replace the planned file panel or borrow another modal descendant of P.
        let panel = execution.resolution.element
        let attached = panel.sheets() ?? []
        guard attached.count <= 1, attached.first.map({ Self.sameElement($0, sheet.dialog) }) ?? true,
              Self.fileDialogContains(sheet.dialog, in: panel) else {
            throw self.targetUnavailable("Go to Folder is no longer attached to the retained file panel.")
        }
        do {
            try self.requireFileExecutionFocus(execution, dialog: sheet.dialog, field: sheet.field)
        } catch FocusError.focusVerificationFailed(_) {
            // AXFocusedWindow may still be the open panel. Require the exact
            // focused field inside its retained child sheet in both layouts.
            guard Self.fileDialogContains(sheet.field, in: sheet.dialog) else {
                throw self.targetUnavailable("Go to Folder field left the retained sheet.")
            }
            try self.requireFileExecutionFocus(execution, field: sheet.field)
        }
    }
}
