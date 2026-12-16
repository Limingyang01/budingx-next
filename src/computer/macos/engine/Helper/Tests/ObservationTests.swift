import Foundation
import PeekabooAutomationKit
import XCTest
@testable import BudingxComputerHelper

final class ObservationTests: XCTestCase {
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
