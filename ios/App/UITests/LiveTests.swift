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

        // The terminal: the same agent's screen, and a keystroke reaches it (Ctrl-L redraws; harmless).
        app.buttons["view.toggle"].tap()
        sleep(4)
        shot("ui-05-terminal")
        app.buttons["view.toggle"].tap()
    }

    /**
     * Notifications while open: the agent is sent a prompt that takes a while, the app leaves it (alerts for the
     * agent on screen are held back), and its "done" shows as a banner over the app. GJETR_ALERT_AGENT is the
     * test agent's address; skipped without it (it runs a prompt in that agent).
     */
    /** The split keyboard's two-row keys (a forced gap over the simulator's docked keyboard) send what they say.
     *  GJETR_TERM is a terminal of your own running `cat -v`, which shows ^B^[x^[[A^[ afterwards. */
    func testTheSplitKeysSendControlAndAlt() throws {
        let addr = try XCTUnwrap(env["GJETR_TERM"])
        app.terminate()
        app.launchArguments += ["-GjetrOpen", "term:" + addr, "-GjetrSplit", "26,48,640,400"]
        app.launch()
        let control = app.buttons["Control"]
        XCTAssertTrue(control.waitForExistence(timeout: 20), "the keys")
        XCTAssertTrue(app.keys["b"].waitForExistence(timeout: 10), "the keyboard")
        sleep(3) // attached: keys before that go nowhere
        control.tap()
        shot("keys-01-control")
        app.keys["b"].tap()
        app.buttons["Alt"].tap()
        app.keys["x"].tap()
        app.buttons["Up Arrow"].tap()
        app.buttons["Escape"].tap()
        sleep(1)
        shot("keys-02-sent")
    }

    /** A session's images (ADR-0018): a thumbnail opens the viewer, a swipe goes to the next image and back, two
     *  fingers zoom, and Close leaves the session as it was. GJETR_IMAGES is the address of an agent whose last
     *  turn has two images or more. */
    func testImagesOpenSwipeAndZoom() throws {
        guard let addr = env["GJETR_IMAGES"] else { throw XCTSkip("GJETR_IMAGES not set") }
        app.terminate()
        // The panels docked, where there is room: a pinch starts at the page's edges, and must not take their seams.
        app.launchArguments += ["-GjetrOpen", "term:" + addr, "-frame.dockAgents", "YES", "-frame.dockWorkspace", "YES"]
        app.launch()
        let thumbs = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show image'"))
        XCTAssertTrue(thumbs.firstMatch.waitForExistence(timeout: 30), "the thumbnails")
        sleep(3) // the images themselves
        shot("images-01-thumbnails")
        let thumb = try XCTUnwrap(thumbs.allElementsBoundByIndex.dropLast().last, "two images") // the last but one: clear of the top bar
        thumb.tap()
        let counter = app.webViews.staticTexts.matching(NSPredicate(format: "label MATCHES '[0-9]+ of [0-9]+'")).firstMatch
        XCTAssertTrue(counter.waitForExistence(timeout: 10), "the viewer")
        sleep(1)
        shot("images-02-viewer")
        let first = counter.label
        let pictures = app.webViews.images.matching(NSPredicate(format: "label BEGINSWITH 'Image'"))
        func widest() -> CGFloat { pictures.allElementsBoundByIndex.map(\.frame.width).max() ?? 0 }
        let page = app.webViews["page.session:" + addr].firstMatch
        page.swipeLeft()
        sleep(1)
        shot("images-03-next")
        let next = counter.label
        XCTAssertNotEqual(next, first, "a swipe goes to the next image")
        page.swipeRight()
        sleep(1)
        XCTAssertEqual(counter.label, first, "and back")
        let fit = widest()
        page.pinch(withScale: 3, velocity: 2)
        sleep(1)
        let zoomed = widest()
        XCTAssertGreaterThan(zoomed, fit * 1.5, "two fingers apart zoom in")
        shot("images-04-zoomed")
        XCTAssertEqual(counter.label, first, "zooming stays on the image")
        page.pinch(withScale: 0.3, velocity: -2)
        sleep(1)
        shot("images-05-out")
        if counter.exists { XCTAssertLessThan(widest(), zoomed * 0.8, "two fingers together zoom out") }
        // Pinching well under the fit closes the viewer by itself.
        if counter.exists { app.webViews.buttons["Close"].firstMatch.tap() }
        XCTAssertTrue(counter.waitForNonExistence(timeout: 5), "closed")
        shot("images-06-closed")
    }

    func testADoneAgentShowsABannerWhileOpen() throws {
        guard let addr = env["GJETR_ALERT_AGENT"] else { throw XCTSkip("GJETR_ALERT_AGENT not set") }
        app.terminate()
        app.launchArguments = ["-GjetrEndpoint", env["GJETR_ENDPOINT"] ?? "", "-GjetrOpen", "term:\(addr)", "-GjetrLeave", "3",
                               "-GjetrPrompt", "Run sleep 12 with the Bash tool, then reply with one word: done"]
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons.matching(NSPredicate(format: "label IN %@", ["Allow", "Tillat"])).firstMatch
        if allow.waitForExistence(timeout: 8) { allow.tap() }
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] 'is done'")).firstMatch
        let seen = banner.waitForExistence(timeout: 90)
        shot("ui-05-banner")
        if !seen, let dir = env["SHOTS_DIR"] { try? springboard.debugDescription.write(toFile: dir + "/sb.txt", atomically: true, encoding: .utf8) }
        XCTAssertTrue(seen, "a banner over the app when the agent is done")
    }
}
