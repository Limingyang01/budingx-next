import Foundation
import XCTest
@testable import BudingxComputerHelper

final class OverlayTests: XCTestCase {
    func testScreensUseLogicalCoordinatesAndPreviousTargetForTies() {
        let screens = [CGRect(x: 0, y: 0, width: 1200, height: 800),
                       CGRect(x: -1200, y: 0, width: 1200, height: 800),
                       CGRect(x: 0, y: 800, width: 1200, height: 800)]
        let spanning = CGRect(x: -100, y: 40, width: 200, height: 80)
        XCTAssertEqual(targetScreen(spanning, frames: screens, previous: 1), 1)
        XCTAssertEqual(targetScreen(spanning, frames: screens, previous: nil), 0)
        let above = CGRect(x: 10, y: -230, width: 200, height: 80)
        XCTAssertEqual(targetScreen(above, frames: screens, previous: 0), 2)
        XCTAssertNil(targetScreen(above, frames: [screens[0]], previous: 2))
    }

    func testClosedGenerationCannotBeRelit() {
        var lease = OverlayLease()
        let id = UUID().uuidString
        XCTAssertTrue(lease.accept("overlayPrepare", task: id, generation: 1, seq: 1))
        XCTAssertTrue(lease.accept("overlayShow", task: id, generation: 1, seq: 2))
        XCTAssertFalse(lease.accept("overlayShow", task: id, generation: 1, seq: 2))
        XCTAssertFalse(lease.accept("overlayShow", task: UUID().uuidString, generation: 1, seq: 3))
        XCTAssertTrue(lease.accept("overlayClose", task: id, generation: 1, seq: 3))
        XCTAssertTrue(lease.accept("overlayClose", task: id, generation: 1, seq: 3))
        XCTAssertFalse(lease.accept("overlayShow", task: id, generation: 1, seq: 4))
        XCTAssertFalse(lease.accept("overlayPrepare", task: id, generation: 1, seq: 5))
        XCTAssertTrue(lease.accept("overlayPrepare", task: id, generation: 2, seq: 1))
    }
}
