import Foundation
import PeekabooAutomationKit
import Testing
@testable import BudingxComputerHelper

@Test func elementTokensRequireTheCurrentWindowAndSnapshot() throws {
    let params: [String: Any] = [
        "pid": 42, "windowId": 7, "processStartedAt": "123", "appPath": "/Notes.app",
        "bounds": ["x": 0, "y": 0, "width": 100, "height": 80],
    ]
    let target = try #require(TargetInfo(params: params))
    let element = DetectedElement(id: "e1", type: .button, bounds: .zero)
    let first = WindowObservation(target: target, id: "a", elements: [element])
    let token = first.token(element)
    #expect(first.resolve(token, for: target)?.id == element.id)
    #expect(first.resolve(element.id, for: target) == nil)
    let next = WindowObservation(target: target, id: "b", elements: [element])
    #expect(next.resolve(token, for: target) == nil)
    let variants: [String: Any] = ["pid": 43, "windowId": 8, "processStartedAt": "124", "appPath": "/Other.app"]
    for (key, value) in variants {
        var changed = params
        changed[key] = value
        let other = try #require(TargetInfo(params: changed))
        #expect(first.resolve(token, for: other) == nil)
    }
}
