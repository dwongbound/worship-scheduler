import XCTest

/// Speed harness (measurement only, never committed to the app). Drives the
/// real app against the perf server and records the app's CPU time and the
/// wall clock per scenario.
final class PerfTests: XCTestCase {
  var app: XCUIApplication!

  override func setUp() {
    continueAfterFailure = false
    app = XCUIApplication()
    app.launchEnvironment["TAPWORSHIP_API_URL"] = ProcessInfo.processInfo.environment["PERF_API_URL"] ?? "http://localhost:3100"
  }

  private var opts: XCTMeasureOptions {
    let o = XCTMeasureOptions()
    o.iterationCount = Int(ProcessInfo.processInfo.environment["PERF_ITERATIONS"] ?? "3") ?? 3
    o.invocationOptions = [.manuallyStart, .manuallyStop]
    return o
  }
  private var metrics: [XCTMetric] {
    var m: [XCTMetric] = [XCTClockMetric(), XCTCPUMetric(application: app)]
    if #available(iOS 26.0, *) { m.append(XCTHitchMetric(application: app)) }
    return m
  }

  private func launchReady() {
    app.launch()
    XCTAssertTrue(app.buttons["Calendar"].waitForExistence(timeout: 60))
    sleep(3)  // let first loads finish
  }
  private func tab(_ name: String) { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch.tap(); usleep(600_000) }
  private func middle() -> XCUICoordinate { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)) }
  private func swipe(left: Bool, pause: useconds_t = 450_000) {
    // On a real phone (live data) swipe over the page title, where no row
    // with swipe actions can be: a full swipe there would confirm or remove.
    #if targetEnvironment(simulator)
    let y = 0.45
    #else
    let y = 0.13
    #endif
    let a = app.coordinate(withNormalizedOffset: CGVector(dx: left ? 0.85 : 0.15, dy: y))
    let b = app.coordinate(withNormalizedOffset: CGVector(dx: left ? 0.25 : 0.75, dy: y))
    a.press(forDuration: 0.01, thenDragTo: b, withVelocity: 1500, thenHoldForDuration: 0)
    usleep(pause)
  }

  func test1ColdLaunch() {
    measure(metrics: metrics, options: opts) {
      app.terminate()
      startMeasuring()
      app.launch()
      // first content: the tab bar plus the first page's heading
      XCTAssertTrue(app.staticTexts["My Schedule"].firstMatch.waitForExistence(timeout: 60))
      stopMeasuring()
      sleep(2)
    }
  }

  func test2SwipeAllTabs() {
    launchReady(); tab("Calendar")
    measure(metrics: metrics, options: opts) {
      startMeasuring()
      for _ in 0..<7 { swipe(left: true) }
      for _ in 0..<7 { swipe(left: false) }
      stopMeasuring()
    }
  }

  private func scrollPage() {
    for _ in 0..<4 { app.swipeUp(velocity: .fast); usleep(300_000) }
    for _ in 0..<4 { app.swipeDown(velocity: .fast); usleep(300_000) }
  }

  func test3ScrollAvailability() {
    launchReady(); tab("Availability")
    measure(metrics: metrics, options: opts) { startMeasuring(); scrollPage(); stopMeasuring() }
  }

  func test4ScrollMySchedule() {
    launchReady(); tab("My Schedule")
    measure(metrics: metrics, options: opts) { startMeasuring(); scrollPage(); stopMeasuring() }
  }

  /// The button on the page on screen: every tab stays loaded side by side,
  /// so the Calendar's "Next month" also exists off to the left.
  private func onScreen(_ label: String) -> XCUIElement {
    let w = app.frame.width
    return app.buttons.matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex
      .first { $0.frame.minX >= 0 && $0.frame.maxX <= w } ?? app.buttons[label].firstMatch
  }
  private func months(_ count: Int) {
    let next = onScreen("Next month"), prev = onScreen("Previous month")
    for _ in 0..<count { next.tap(); usleep(250_000) }
    for _ in 0..<count { prev.tap(); usleep(250_000) }
  }

  func test5CalendarMonths() {
    launchReady(); tab("Calendar")
    measure(metrics: metrics, options: opts) { startMeasuring(); months(6); stopMeasuring() }
  }

  func test6AvailabilityMonths() {
    launchReady(); tab("Availability")
    app.buttons["Month"].firstMatch.tap(); usleep(800_000)
    measure(metrics: metrics, options: opts) { startMeasuring(); months(6); stopMeasuring() }
  }

  func test7TapDays() {
    launchReady(); tab("Calendar")
    measure(metrics: metrics, options: opts) {
      startMeasuring()
      for i in 0..<10 {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.12 + 0.12 * Double(i % 7), dy: 0.30 + 0.07 * Double(i % 4))).tap()
        usleep(400_000)
      }
      stopMeasuring()
    }
  }

  func test8TeamSearch() {
    launchReady(); tab("Admin")
    if app.buttons["Team"].firstMatch.exists { app.buttons["Team"].firstMatch.tap(); usleep(800_000) }
    measure(metrics: metrics, options: opts) {
      app.buttons["Search everyone"].firstMatch.tap(); usleep(500_000)
      startMeasuring()
      app.typeText("perf")
      usleep(500_000)
      for _ in 0..<4 { app.typeText(XCUIKeyboardKey.delete.rawValue); usleep(150_000) }
      app.typeText("al"); usleep(500_000)
      for _ in 0..<2 { app.typeText(XCUIKeyboardKey.delete.rawValue); usleep(150_000) }
      stopMeasuring()
      if app.buttons["Close search"].exists { app.buttons["Close search"].tap() } else if app.buttons["Cancel"].exists { app.buttons["Cancel"].tap() }
      usleep(500_000)
    }
  }

  private static let tabNames = ["Calendar", "My Schedule", "Availability", "Admin", "Settings"]
  /// Which tab the tab bar shows as selected (one accessibility query).
  private func selectedTab() -> String {
    let ors = Self.tabNames.map { "label BEGINSWITH '\($0)'" }.joined(separator: " OR ")
    let el = app.buttons.matching(NSPredicate(format: "selected == true AND (\(ors))")).firstMatch
    let l = el.exists ? el.label : "?"
    return Self.tabNames.first { l.hasPrefix($0) } ?? l
  }

  func test0Screens() {
    launchReady()
    for t in Self.tabNames {
      tab(t); sleep(1)
      let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = t; a.lifetime = .keepAlways; add(a)
    }
    print("SELECTED", selectedTab())
  }

  /// 20 immediate reverse swipes and 20 quick same-direction ones; prints how
  /// many moved the tab. Nothing waits between a swipe and the check after it
  /// except the check itself.
  func test9SwipeCounts() {
    launchReady(); tab("Availability"); sleep(1)
    var revOK = 0, revN = 0
    for _ in 0..<10 {
      let a = selectedTab(); swipe(left: true, pause: 0); let b = selectedTab()
      revN += 1; if b != a { revOK += 1 }
      swipe(left: false, pause: 0); let c = selectedTab()
      revN += 1; if c != b { revOK += 1 }
      print("REV", a, b, c)
    }
    tab(Self.tabNames[0]); sleep(1)
    var sameOK = 0, sameN = 0
    let n = Self.tabNames.count - 1
    for round in 0..<5 {
      let left = round % 2 == 0
      for _ in 0..<n {
        let a = selectedTab(); swipe(left: left, pause: 0); let b = selectedTab()
        if sameN < 20 { sameN += 1; if b != a { sameOK += 1 } }
        print("SAME", left ? "L" : "R", a, b)
      }
    }
    print("SWIPECOUNT reverse \(revOK)/\(revN) same \(sameOK)/\(sameN)")
  }
}
