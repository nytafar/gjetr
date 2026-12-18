import XCTest
@testable import Gjetr

final class PagesTests: XCTestCase {
    func testSessionURLCarriesTheAddress() {
        let u = Pages.session(addr: "box/t7", theme: "natt", scale: 115)
        XCTAssertEqual(u.scheme, "gjetr")
        XCTAssertTrue(u.absoluteString.contains("addr=box/t7"))
        XCTAssertTrue(Pages.isOwn(u))
        XCTAssertFalse(Pages.isOwn(URL(string: "https://example.com")))
    }
}
