import GjetrCore
import XCTest
@testable import Gjetr

final class PagesTests: XCTestCase {
    func testSessionURLCarriesTheAddress() {
        let u = Pages.session(addr: "box/t7", theme: ResolvedTheme.resolve(ShellPrefs(store: UserDefaults(suiteName: "t.\(UUID())")!), systemDark: true, tablet: false, tables: AppModel.tables), scale: 115)
        XCTAssertEqual(u.scheme, "gjetr")
        XCTAssertTrue(u.absoluteString.contains("addr=box/t7"))
        XCTAssertTrue(Pages.isOwn(u))
        XCTAssertTrue(u.absoluteString.contains("mode=dark"), "the theme's axes in the address (theme-attrs.js)")
        XCTAssertFalse(Pages.isOwn(URL(string: "https://example.com")))
    }

    func testTheBundleHasTheThemeTables() {
        XCTAssertGreaterThan(AppModel.tables.themes.count, 1, "themes.json from scripts/gen-themes.mjs")
        XCTAssertNotNil(AppModel.tables.colors("default", dark: true, oled: true)?["surface"])
    }
}
