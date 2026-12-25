// The theme a page reads from its address (theme-attrs.js THEME_QUERY), against fixtures/theme/query.json: the
// pages' test and android's HybridLogicTest read the same file, so an axis one app leaves out fails here.
import Foundation
import XCTest
@testable import GjetrCore

final class ThemeQueryTests: XCTestCase {
    private func prefs() -> ShellPrefs { ShellPrefs(store: UserDefaults(suiteName: "themeQuery-\(UUID().uuidString)")!) }

    func testThePageAddressCarriesEveryThemeKey() throws {
        let keys = try Fixtures.json("theme/query.json") as! [String]
        let theme = ResolvedTheme.resolve(prefs(), systemDark: true, tablet: false, tables: .fallback)
        XCTAssertEqual(theme.query.map(\.0), keys)
    }

    func testZenIsOffUnlessItIsChosen() {
        let p = prefs()
        XCTAssertEqual(ResolvedTheme.resolve(p, systemDark: false, tablet: true, tables: .fallback).zen, "off")
        p.set("zen", "on")
        XCTAssertEqual(ResolvedTheme.resolve(p, systemDark: false, tablet: true, tables: .fallback).zen, "on")
    }

    func testTheDisplayIsAScreenUnlessInkIsChosen() {
        let p = prefs()
        XCTAssertEqual(ResolvedTheme.resolve(p, systemDark: false, tablet: true, tables: .fallback).display, "screen")
        p.set("displayAxis", "ink")
        XCTAssertEqual(ResolvedTheme.resolve(p, systemDark: false, tablet: true, tables: .fallback).display, "ink")
    }
}
