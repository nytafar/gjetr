@testable import GjetrCore
import XCTest

@MainActor
final class HostImagesTests: XCTestCase {
    private func image(_ n: Int) -> HostImage { HostImage(answer: JSON.text(["mediaType": "image/png", "data": Data(count: n).base64EncodedString()]))! }

    func testThePathNamesAnImage() {
        XCTAssertEqual(ImageRef(encodedPath: "/gjetr-image/k1/u-9/2"), ImageRef(sessionKey: "k1", record: "u-9", index: 2))
        XCTAssertEqual(ImageRef(encodedPath: "/gjetr-image/%2Fhome%2Fx%201.jsonl/a+b/0"), ImageRef(sessionKey: "/home/x 1.jsonl", record: "a+b", index: 0))
        for bad in ["", "/native.html", "/gjetr-image/", "/gjetr-image/k/r", "/gjetr-image/k/r/1/x", "/gjetr-image//r/1", "/gjetr-image/k//1", "/gjetr-image/k/r/",
                    "/gjetr-image/k/r/-1", "/gjetr-image/k/r/1e3", "/gjetr-image/k/r/9999999", "/gjetr-image/k%zz/r/1", "/gjetr-image/\(String(repeating: "k", count: 201))/r/1"] {
            XCTAssertNil(ImageRef(encodedPath: bad), bad)
        }
    }

    func testOnlyRasterImagesAreServed() {
        XCTAssertEqual(HostImage(answer: #"{"mediaType":"image/JPG; x=1","data":"AAEC"}"#)?.mediaType, "image/jpeg")
        for bad in [#"{"mediaType":"image/svg+xml","data":"AAEC"}"#, #"{"mediaType":"image/png","data":"%%"}"#, #"{"mediaType":"image/png","data":""}"#, "{}"] {
            XCTAssertNil(HostImage(answer: bad), bad)
        }
    }

    func testFetchedOnceKeptAndAFailureAskedAgain() async {
        var asked: [Int] = []
        var fails = true
        let images = HostImages(maxBytes: 10) { ref in
            asked.append(ref.index)
            await Task.yield()
            return ref.index == 9 && fails ? nil : self.image(4)
        }
        func ref(_ i: Int) -> ImageRef { ImageRef(sessionKey: "k", record: "r", index: i) }
        async let a = images.get(ref(1))
        async let b = images.get(ref(1))
        let both = await (a, b)
        XCTAssertNotNil(both.0)
        XCTAssertEqual(both.0, both.1)
        XCTAssertEqual(asked, [1])
        _ = await images.get(ref(2))
        _ = await images.get(ref(1)) // used again: 2 is now the oldest
        _ = await images.get(ref(3)) // 12 bytes: 2 goes
        _ = await images.get(ref(1))
        XCTAssertEqual(asked, [1, 2, 3])
        _ = await images.get(ref(2))
        XCTAssertEqual(asked, [1, 2, 3, 2])
        let none = await images.get(ref(9))
        XCTAssertNil(none)
        fails = false
        let some = await images.get(ref(9))
        XCTAssertNotNil(some)
    }
}
