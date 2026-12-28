import ApplicationServices
import AXorcist
import Foundation
import PeekabooFoundation

@MainActor
extension DialogService {
    // Budingx: only an exact file URL can replace path navigation. A bare
    // filename can occur in a sidebar, a different directory or a search.
    static func matchesFileURL(_ url: URL?, path: String) -> Bool {
        guard let url, url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
              url.query == nil, url.fragment == nil else { return false }
        return url.standardizedFileURL.path == path
    }

    struct DirectFileRow {
        let table: Element
        let row: Element
        let file: Element
        let path: String

        @MainActor
        func matches(in panel: Element) -> Bool {
            DialogService.matchesFileURL(self.file.url(), path: self.path) &&
                DialogService.fileDialogContains(self.file, in: self.row) &&
                DialogService.fileDialogContains(self.row, in: self.table) &&
                DialogService.fileDialogContains(self.table, in: panel)
        }

        @MainActor
        func selected(in panel: Element) -> Bool {
            guard let rows = self.table.attribute(Attribute<[AXUIElement]>("AXSelectedRows")),
                  rows.count == 1, let first = rows.first,
                  DialogService.sameElement(Element(first), self.row) else { return false }
            return self.matches(in: panel)
        }
    }

    private func visibleFileRow(path: String, execution: FileExecution) async throws -> DirectFileRow? {
        let panel = execution.resolution.element
        let pid = execution.target.identity.ownerProcessIdentifier
        let budget = try DialogOperationDeadline.bounded(timeoutSeconds: 1, operationName: "visible file discovery")
        var match: DirectFileRow?
        do {
            _ = try await self.visitFileDialogTree(from: panel, execution: execution, budget: budget) { item, node in
                guard ["AXRow", "AXCell", "AXStaticText", "AXImage"].contains(node.evidence.role),
                      item.pid() == pid, Self.matchesFileURL(item.url(), path: path) else { return .descend }
                var row = item
                for _ in 0..<4 {
                    if row.role() == "AXRow" { break }
                    guard let parent = row.parent(), parent.pid() == pid, parent != panel else { return .descend }
                    row = parent
                }
                guard row.role() == "AXRow", row.isEnabled() != false,
                      let table = row.parent(), table.pid() == pid,
                      ["AXTable", "AXOutline"].contains(table.role() ?? ""),
                      table.isAttributeSettable(named: "AXSelectedRows") else { return .descend }
                match = DirectFileRow(table: table, row: row, file: item, path: path)
                return .matched
            }
        } catch PeekabooError.timeout(_) {
            return nil
        } catch PeekabooError.accessibilityIncomplete(_) {
            return nil
        }
        return match
    }

    func selectVisibleFile(path: String, execution: FileExecution) async throws -> DesktopActionOutcome? {
        guard let match = try await self.visibleFileRow(path: path, execution: execution),
              match.matches(in: execution.resolution.element) else { return nil }
        try self.requireFileExecutionFocus(execution)
        self.pickerPhase = "row_select"
        execution.directFileRow = match
        guard match.table.setValue([match.row.underlyingElement], forAttribute: "AXSelectedRows") else {
            // A setter failure can mean response loss. Do not attempt a keyboard fallback.
            throw DesktopActionFailure.indeterminate(
                delivery: .init(mechanism: .accessibilityValue, mode: .foreground),
                evidence: .completionUnknown, unitCount: .one,
                message: "Unable to confirm the file row selection.", hint: "Observe the panel before continuing.")
        }
        return .dispatchedUnverified(
            delivery: .init(mechanism: .accessibilityValue, mode: .foreground),
            evidence: .deliveryAccepted, unitCount: .one)
    }

    func fileSelectionMetadata(
        _ element: Element,
        execution: FileExecution?,
        budget: DialogOperationDeadline) async throws -> DialogFileSelectionMetadata
    {
        if let execution {
            return try await self.discoveryReaders.fileSelection(
                element, execution.target.identity.processIdentity, budget)
        }
        return DialogFileSelectionMetadata.readDirect(element)
    }

    /// A bare stem counts only when the panel would display it, so a parent folder named like the file is not evidence.
    nonisolated static func fileDialogSelectionNames(
        path: String,
        displayName: (String) -> String = { FileManager.default.displayName(atPath: $0) }) -> Set<String>
    {
        [URL(fileURLWithPath: path).lastPathComponent.lowercased(), displayName(path).lowercased()]
    }

    func fileDialogHasSelectedFile(
        _ path: String,
        in dialog: Element,
        execution: FileExecution? = nil,
        budget: DialogOperationDeadline) async throws -> Bool
    {
        let names = Self.fileDialogSelectionNames(path: path)
        return try await self.visitFileDialogTree(from: dialog, execution: execution, budget: budget) { element, _ in
            let metadata = try await self.fileSelectionMetadata(element, execution: execution, budget: budget)
            let selectedItems = metadata.selectedItems + (metadata.isSelected ? [element] : [])
            for item in selectedItems {
                let matches = try await self.visitFileDialogTree(
                    from: item,
                    execution: execution,
                    budget: budget,
                    maximumDepth: 4,
                    allowRootDialog: false,
                    visit: { descendant, _ in
                        let metadata = try await self.fileSelectionMetadata(
                            descendant, execution: execution, budget: budget)
                        return metadata.names.contains { names.contains($0.lowercased()) } ? .matched : .descend
                    })
                if matches {
                    return .matched
                }
            }
            // A container that reports its selection needs no row-by-row walk; large folders must fit the budget.
            return metadata.selectedItems.isEmpty ? .descend : .skipChildren
        }
    }

    func verifyFileSelection(
        _ path: String,
        in dialog: Element,
        execution: FileExecution? = nil) async throws
    {
        let budget = try DialogOperationDeadline.bounded(
            timeoutSeconds: 3,
            operationName: "file selection verification")
        do {
            repeat {
                if let direct = execution?.directFileRow {
                    if direct.selected(in: dialog) { return }
                } else if try await self.fileDialogHasSelectedFile(path, in: dialog, execution: execution, budget: budget) {
                    return
                }
                try await Task.sleep(for: .milliseconds(100))
            } while budget.remainingSeconds > 0
        } catch let error as PeekabooError {
            guard case .timeout = error else { throw error }
        }
        throw DialogError.fileSelectionNotVerified(path: path)
    }

    func confirmFileDialog(
        in dialog: Element,
        buttonText: String,
        selectedFile: String?,
        execution: FileExecution? = nil) async throws -> DialogActionResult
    {
        if let selectedFile {
            self.pickerPhase = "selection_check"
            try await self.verifyFileSelection(selectedFile, in: dialog, execution: execution)
        }
        self.pickerPhase = "panel_open"
        return try await self.clickButton(
            in: dialog,
            buttonText: buttonText,
            allowFallbackToDefaultAction: true,
            allowGlobalFallback: true,
            execution: execution)
    }
}
