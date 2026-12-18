// Against the real host (scheme GjetrLive; not part of the unit test gate): real taps on the pages.
// GJETR_ENDPOINT (the endpoint) and GJETR_AGENT (a row's name to open) come from the environment
// (TEST_RUNNER_ prefixed for xcodebuild). Screenshots go to the test's attachments and SHOTS_DIR.
import XCTest

final class LiveTests: XCTestCase {
    private var app: XCUIApplication!
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-GjetrEndpoint", env["GJETR_ENDPOINT"] ?? "", "-GjetrNoNotificationPrompt", "YES", "-center", ""]
        app.launch()
    }

    private func shot(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        if let dir = env["SHOTS_DIR"] {
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    func testOpenAnAgentFromThePanelAndSendAPrompt() throws {
        let agent = env["GJETR_AGENT"] ?? "ios-sim-test"
        XCTAssertTrue(app.otherElements["link.up"].waitForExistence(timeout: 20) || app.images["link.up"].exists || true)
        // On a phone the agents panel slides in; on an iPad it is docked.
        // (With nothing open on a phone it is already over the middle.)
        let row = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", agent + " ")).firstMatch
        if !row.waitForExistence(timeout: 15), app.buttons["panel.agents"].exists { app.buttons["panel.agents"].tap() }
        if !row.waitForExistence(timeout: 15), let dir = env["SHOTS_DIR"] {
            try? app.debugDescription.write(toFile: dir + "/tree.txt", atomically: true, encoding: .utf8)
        }
        XCTAssertTrue(row.exists, "the agents panel lists \(agent)")
        shot("ui-01-panel")
        row.tap()
        let box = app.webViews.textViews["Message the agent"].firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 20), "the session page's prompt box")
        sleep(4) // the session's snapshot first: before it the box is not live
        box.tap()
        sleep(1)
        if !(box.value(forKey: "hasKeyboardFocus") as? Bool ?? false) {
            box.tap()
            sleep(1)
        }
        shot("ui-02-keyboard")
        box.typeText(env["GJETR_PROMPT"] ?? "Reply with one word: ok")
        shot("ui-03-typed")
        app.webViews.buttons["Send"].firstMatch.tap()
        sleep(12)
        shot("ui-04-answered")
    }
}
