import Foundation
import PeekabooAutomationKit
import XCTest
@testable import BudingxComputerHelper

final class OCRFindTests: XCTestCase {
    private let window = CGRect(x: -200, y: 100, width: 400, height: 200)
    private let result = OCRTextResult(
        observations: ["无关", "微信助手", "微信"].map {
            OCRTextObservation(text: $0, confidence: 0.9,
                boundingBox: CGRect(x: 0.25, y: 0.25, width: 0.5, height: 0.25))
        }, imageSize: CGSize(width: 800, height: 400))

    func testFindCountsOnlyMatchingLinesAndLimitsEvidence() throws {
        let meta = Helper.ocrFallback(result, bounds: window, query: "微信", limit: 1, controlType: "")
        XCTAssertEqual(meta["source"] as? String, "ocr")
        XCTAssertEqual(meta["count"] as? Int, 2)
        let matches = try XCTUnwrap(meta["matches"] as? [[String: Any]])
        XCTAssertEqual(matches.count, 1)
        let line = try XCTUnwrap(matches.first)
        XCTAssertEqual(line["text"] as? String, "微信助手")
        XCTAssertEqual(line["bounds"] as? [String: Int], ["x": -100, "y": 200, "width": 200, "height": 50])
        XCTAssertEqual(line["center"] as? [String: Int], ["x": 0, "y": 225])
        XCTAssertNil(line["elementId"])
    }

    func testOCRCannotProveControlTypeOrInventMatches() {
        let typed = Helper.ocrFallback(result, bounds: window, query: "微信", limit: 1, controlType: "button")
        XCTAssertNil(typed["matches"])
        XCTAssertNotNil(typed["ocr"])
        let missing = Helper.ocrFallback(result, bounds: window, query: "不存在", limit: 1, controlType: "")
        XCTAssertEqual(missing["count"] as? Int, 0)
    }
}
