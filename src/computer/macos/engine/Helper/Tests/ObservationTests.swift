import Foundation
@testable import PeekabooAutomationKit
import XCTest
@testable import BudingxComputerHelper

final class ObservationTests: XCTestCase {
    @MainActor
    func testDirectSelectionRequiresAnExactLocalURL() {
        let path = "/tmp/folder a/report.txt"
        XCTAssertTrue(DialogService.matchesFileURL(URL(fileURLWithPath: path), path: path))
        XCTAssertFalse(DialogService.matchesFileURL(URL(fileURLWithPath: "/tmp/b/report.txt"), path: path))
        XCTAssertFalse(DialogService.matchesFileURL(URL(string: "https://example.test/tmp/folder%20a/report.txt"), path: path))
        XCTAssertFalse(DialogService.matchesFileURL(nil, path: path))
    }

    @MainActor
    func testNavigationRequiresTheOriginalPanelOrItsUniqueAttachedSheet() {
        func resolve(_ parents: [Int: Int], attached: [Int] = [], foreign: Int? = nil) -> Int? {
            DialogService.navigationDialog(
                field: 4, panel: 1, attached: attached,
                parent: { parents[$0] }, owned: { $0 != foreign }, isSheet: { $0 == 2 || $0 == 8 })
        }
        XCTAssertEqual(resolve([4: 3, 3: 2, 2: 1]), 2)
        XCTAssertEqual(resolve([4: 2], attached: [2]), 2)
        XCTAssertNil(resolve([4: 2, 2: 7]))
        XCTAssertNil(resolve([4: 2, 2: 1], attached: [8]))
        XCTAssertNil(resolve([4: 2, 2: 1], attached: [2, 8]))
        XCTAssertNil(resolve([4: 2, 2: 1], foreign: 2))
        XCTAssertNil(resolve([4: 1]))
        XCTAssertNil(resolve([4: 2, 2: 8, 8: 1]))
        XCTAssertNil(resolve([4: 3, 3: 4]))
    }

    @MainActor
    func testNavigationWaitsOnlyForTransientFocusFailure() async throws {
        var checks = 0
        try await DialogService.waitForNavigationFocus(
            deadline: .now.advanced(by: .seconds(1)), pollInterval: .milliseconds(1))
        {
            checks += 1
            if checks == 1 { throw FocusError.focusVerificationFailed(7) }
        }
        XCTAssertEqual(checks, 2)
        do {
            try await DialogService.waitForNavigationFocus(
                deadline: .now.advanced(by: .seconds(1)), pollInterval: .milliseconds(1))
            {
                checks += 1
                throw FocusError.windowNotFound(7)
            }
            XCTFail("A changed window must stop navigation")
        } catch FocusError.windowNotFound(_) {}
        XCTAssertEqual(checks, 3)
    }

    @MainActor
    func testNavigationRequiresTwoConsecutiveExactPathReads() async throws {
        let path = "/tmp/sample.txt"
        var values = [nil, path, "/other/sample.txt", path, path]
        try await DialogService.waitForNavigationPath(path, pollInterval: .milliseconds(1)) {
            values.removeFirst()
        }
        XCTAssertTrue(values.isEmpty)
        do {
            try await DialogService.waitForNavigationPath(path, timeout: .milliseconds(10)) { "/other/sample.txt" }
            XCTFail("Wrong directory must not authorize Return")
        } catch {}
    }

    func testAttachmentRequestPinsOriginalOwnerAndNeverActivatesOtherWindows() throws {
        let base: [String: Any] = ["windowId": 7, "pid": 42, "windowRole": "sheet",
            "bounds": ["x": 0, "y": 0, "width": 300, "height": 200]]
        let path = "/tmp/document.txt"
        let unknown = try XCTUnwrap(TargetInfo(params: base))
        XCTAssertThrowsError(try Helper.attachmentRequest(unknown, path: path))
        for owner in [0, 5] {
            let panel = try XCTUnwrap(TargetInfo(params: base.merging(
                ["filePicker": true, "ownerWindowId": owner]) { _, new in new }))
            let request = try Helper.attachmentRequest(panel, path: path)
            XCTAssertEqual(request.target.processIdentifier, 42)
            XCTAssertEqual(request.target.windowID, owner == 0 ? 7 : owner)
            XCTAssertFalse(request.focus.autoFocus)
            XCTAssertNil(request.filename)
            XCTAssertThrowsError(try Helper.attachmentRequest(panel, path: "../wrong"))
        }
    }

    func testExactObservationOnlyRequestsAXWhenDetectingElements() {
        for mode in [DetectionMode.none, .accessibility, .accessibilityAndOCR] {
            let request = Helper.observationRequest(windowID: 17, mode: mode, scale: .logical1x,
                                                    budget: AXTraversalBudget(), snapshotID: nil)
            XCTAssertEqual(request.target, .windowID(17))
            XCTAssertEqual(request.detection.requiresFreshAccessibilityTree, mode != .none)
            XCTAssertFalse(request.output.saveSnapshot)
            XCTAssertFalse(request.output.saveRawScreenshot)
            XCTAssertFalse(request.detection.allowWebFocusFallback)
        }
    }

    func testFailedClickKeepsOnlyStructuredEngineEvidence() {
        let receipt = engineReceipt(.refused(reason: .targetUnavailable))
        XCTAssertEqual(receipt["state"] as? String, "refused")
        XCTAssertEqual(receipt["retrySafety"] as? String, "safe")
        XCTAssertNil(receipt["message"])
        let sent = engineReceipt(.dispatchedUnverified(
            delivery: .init(mechanism: .windowTargetedEvents, mode: .background),
            evidence: .deliveryAccepted, unitCount: .one))
        XCTAssertEqual(sent["units"] as? Int, 1)
        XCTAssertEqual(sent["retrySafety"] as? String, "unsafe")
    }

    func testEngineEvidenceAndTruncationSurviveTheAdapter() throws {
        let delivered = try actionReceipt(.dispatchedUnverified(
            delivery: .init(mechanism: .windowTargetedEvents, mode: .background), evidence: .deliveryAccepted))
        XCTAssertEqual(delivered["verification"] as? String, "sent")
        let receipt = try XCTUnwrap(delivered["receipt"] as? [String: String])
        XCTAssertEqual(receipt["retrySafety"], "unsafe")
        XCTAssertEqual(receipt["mode"], "background")
        XCTAssertEqual(try actionReceipt(.confirmedNoChange())["verification"] as? String, "observed")
        XCTAssertThrowsError(try actionReceipt(nil))
        XCTAssertEqual(Helper.truncation(.init(maxElementCountReached: true))["elements"], true)
        let main = try XCTUnwrap(TargetInfo(params: ["pid": 42, "windowId": 7,
            "bounds": ["x": 10, "y": 20, "width": 300, "height": 200]]))
        XCTAssertFalse(main.usesForegroundClick)
    }

    func testForegroundPointRequiresExactVisibleWindowAndOwner() throws {
        var params: [String: Any] = ["pid": 42, "windowId": 7, "windowRole": "window",
            "dispatch": "foreground", "bounds": ["x": 0, "y": 0, "width": 200, "height": 100]]
        XCTAssertTrue(try XCTUnwrap(TargetInfo(params: params)).usesForegroundClick)
        params["ownerWindowId"] = 8
        XCTAssertFalse(try XCTUnwrap(TargetInfo(params: params)).usesForegroundClick)
        let target = try XCTUnwrap(TargetInfo(params: ["pid": 42, "windowId": 7,
            "bounds": ["x": -100, "y": 0, "width": 100, "height": 80]]))
        let point = CGPoint(x: -10, y: 20)
        func check(_ hit: Int, pid: Int = 42, live: CGRect? = nil) -> String? {
            target.hitFailure(point, mouseWindow: hit, ownerPID: pid, bounds: live ?? target.bounds)
        }
        // A click-through overlay can overlap this rectangle while AppKit hits window 7.
        XCTAssertNil(check(7))
        XCTAssertEqual(check(6), "hit_window")
        XCTAssertEqual(check(0), "hit_missing")
        XCTAssertEqual(check(7, pid: 43), "hit_owner")
        XCTAssertNil(check(7, live: target.bounds.offsetBy(dx: 0.5, dy: 0)))
        XCTAssertEqual(check(7, live: target.bounds.offsetBy(dx: 3, dy: 0)), "hit_bounds")
        XCTAssertEqual(target.hitFailure(.zero, mouseWindow: 7, ownerPID: 42, bounds: target.bounds), "hit_outside")
    }

    func testSheetClickRequiresTheExactPanelEvenWithSharedWindowID() throws {
        let window = try XCTUnwrap(TargetInfo(params: ["pid": 42, "windowId": 7,
            "bounds": ["x": 0, "y": 0, "width": 300, "height": 200],
            "windowRole": "sheet", "filePicker": true]))
        let point = CGPoint(x: 10, y: 10)
        XCTAssertTrue(window.usesForegroundClick)
        func check(_ hit: Int, _ panelVerified: Bool) -> String? {
            window.hitFailure(point, mouseWindow: hit, ownerPID: 42, bounds: window.bounds,
                              sheetVerified: panelVerified)
        }
        XCTAssertEqual(check(7, false), "hit_sheet")
        XCTAssertEqual(check(8, true), "hit_window")
        XCTAssertNil(check(7, true))
    }

    func testMouseHitUsesPrimaryScreenPointsEvenOnOtherDisplays() {
        XCTAssertEqual(appKitPoint(CGPoint(x: -20, y: -90), primaryTop: 900), CGPoint(x: -20, y: 990))
        XCTAssertEqual(appKitPoint(CGPoint(x: 30, y: 980), primaryTop: 900), CGPoint(x: 30, y: -80))
    }

    func testCustomTextReceiverRequiresFocusedWritableSelection() {
        func accepts(_ role: String, _ enabled: Bool?, _ focused: Bool, _ selection: Bool) -> Bool {
            WindowFocus.canEdit(role: role, enabled: enabled, focused: focused, writableSelection: selection)
        }
        XCTAssertTrue(accepts("AXSearchField", true, true, false))
        XCTAssertTrue(accepts("AXGroup", true, true, true))
        XCTAssertTrue(accepts("AXTextField", nil, true, true))
        XCTAssertFalse(accepts("AXTextField", false, true, true))
        XCTAssertFalse(accepts("AXGroup", true, true, false))
        XCTAssertFalse(accepts("AXGroup", true, false, true))
        XCTAssertFalse(accepts("AXButton", true, true, true))
        XCTAssertFalse(accepts("AXSecureTextField", true, true, true))
    }

    func testNativeOpenPanelAndGoToFolderEvidence() {
        for identifier in ["NSOpenPanel", "open-panel", "com.apple.NSOpenPanel"] {
            XCTAssertTrue(WindowFocus.identifiesOpenPanel(identifier))
        }
        for identifier in ["", "save-panel", "NSSavePanel", "AXSheet"] {
            XCTAssertFalse(WindowFocus.identifiesOpenPanel(identifier))
        }
        XCTAssertTrue(WindowFocus.hasOpenPanelControls(primary: "打开", cancel: true, browser: true, pathField: false))
        XCTAssertTrue(WindowFocus.hasOpenPanelControls(primary: "Go", cancel: true, browser: false, pathField: true))
        XCTAssertFalse(WindowFocus.hasOpenPanelControls(primary: "Open", cancel: true, browser: false, pathField: false))
        XCTAssertFalse(WindowFocus.hasOpenPanelControls(primary: "保存", cancel: true, browser: true, pathField: true))
    }

    func testOnlyGoToFolderCanUseThePreparedSheetException() {
        let sheet = WindowFocus(id: 7, owner: nil, role: "sheet", source: "axWindow", search: false, picker: false)
        let chat = WindowFocus(id: 7, owner: nil, role: "window", source: "axWindow", search: false, picker: false)
        let go = ["Command", "Shift", "G"]
        XCTAssertTrue(sheet.canNavigateToFolder(go, prepared: true))
        XCTAssertFalse(sheet.canNavigateToFolder(go, prepared: false))
        XCTAssertFalse(chat.canNavigateToFolder(go, prepared: true))
        XCTAssertFalse(sheet.canNavigateToFolder(["enter"], prepared: true))
        XCTAssertFalse(sheet.canNavigateToFolder(go + ["return"], prepared: true))
    }

    func testForegroundFindOnlyForOrdinaryWindows() {
        let window = WindowFocus(id: 7, owner: nil, role: "window", source: "axWindow", search: false, picker: false)
        let sheet = WindowFocus(id: 7, owner: 6, role: "sheet", source: "axWindow", search: false, picker: true)
        XCTAssertTrue(window.canFind(["f", "command"]))
        XCTAssertFalse(window.canFind(["cmd", "shift", "f"]))
        XCTAssertFalse(window.canFind(["cmd", "v"]))
        XCTAssertFalse(sheet.canFind(["cmd", "f"]))
    }

    func testDispatchRejectsChangedReceiverOnSameWindow() throws {
        let base: [String: Any] = ["pid": 42, "windowId": 7,
            "bounds": ["x": 0, "y": 0, "width": 100, "height": 80]]
        let search = try XCTUnwrap(TargetInfo(params: base.merging([
            "windowRole": "window", "requireSearchFocus": true]) { _, new in new }))
        let picker = try XCTUnwrap(TargetInfo(params: base.merging([
            "windowRole": "sheet", "filePicker": true]) { _, new in new }))
        let field = WindowFocus(id: 7, owner: nil, role: "window", source: "axElement", search: true, picker: false)
        let chat = WindowFocus(id: 7, owner: nil, role: "window", source: "axWindow", search: false, picker: false)
        let sheet = WindowFocus(id: 7, owner: nil, role: "sheet", source: "axWindow", search: false, picker: true)
        XCTAssertTrue(field.matches(search))
        XCTAssertFalse(chat.matches(search))
        XCTAssertFalse(sheet.matches(search))
        XCTAssertTrue(sheet.matches(picker))
        XCTAssertFalse(chat.matches(picker))
        XCTAssertFalse(WindowFocus(id: 7, owner: nil, role: "sheet", source: "axWindow",
                                   search: false, picker: false).matches(picker))
    }

    func testTextReceiptNeedsChangedValueAtSameReceiver() {
        XCTAssertTrue(WindowFocus.inserted("测试", before: "", after: "测试"))
        XCTAssertTrue(WindowFocus.inserted("微信", before: "你好", after: "你好微信"))
        XCTAssertFalse(WindowFocus.inserted("微信", before: "微信", after: "微信"))
        XCTAssertFalse(WindowFocus.inserted("微信", before: "", after: nil))
        XCTAssertFalse(WindowFocus.inserted("微信", before: "微信", after: "微信聊天"))
    }

    func testSearchRequiresARecognizedSearchField() {
        XCTAssertTrue(WindowFocus.isSearch("AXTextField", "AXSearchField", nil))
        XCTAssertTrue(WindowFocus.isSearch("AXTextField", nil, "搜索"))
        XCTAssertFalse(WindowFocus.isSearch("AXTextArea", nil, "搜索"))
        XCTAssertFalse(WindowFocus.isSearch("AXTextField", "AXSecureTextField", "Search"))
    }

    func testElementTokensRequireTheCurrentWindowAndSnapshot() throws {
        let params: [String: Any] = [
            "pid": 42, "windowId": 7, "processStartedAt": "123", "appPath": "/Notes.app",
            "bounds": ["x": 0, "y": 0, "width": 100, "height": 80],
        ]
        let target = try XCTUnwrap(TargetInfo(params: params))
        let element = DetectedElement(id: "e1", type: .button, bounds: .zero)
        let first = WindowObservation(target: target, id: "a", elements: [element])
        let token = first.token(element)
        XCTAssertEqual(first.resolve(token, for: target)?.id, element.id)
        XCTAssertNil(first.resolve(element.id, for: target))
        let next = WindowObservation(target: target, id: "b", elements: [element])
        XCTAssertNil(next.resolve(token, for: target))
        let variants: [String: Any] = ["pid": 43, "windowId": 8, "processStartedAt": "124", "appPath": "/Other.app"]
        for (key, value) in variants {
            var changed = params
            changed[key] = value
            let other = try XCTUnwrap(TargetInfo(params: changed))
            XCTAssertNil(first.resolve(token, for: other))
        }
    }
}
