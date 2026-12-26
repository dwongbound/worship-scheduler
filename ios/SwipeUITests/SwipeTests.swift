import XCTest

/// Measurement only, never committed: start a tab swipe ON something
/// tappable and count how often letting go opens it. Local test server only.
final class SwipeTests: XCTestCase {
  var app: XCUIApplication!

  override func setUp() {
    continueAfterFailure = true
    app = XCUIApplication()
    app.launchEnvironment["TAPWORSHIP_API_URL"] = "http://localhost:3100"
    app.launchArguments += ["-appearance.theme", "light"]
  }

  // MARK: helpers
  private func tab(_ name: String) {
    app.buttons.matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex
      .first { $0.frame.minY > app.frame.height - 140 && $0.isHittable }?.tap()
    usleep(600_000)
  }
  private func onScreen(_ q: XCUIElementQuery, _ pred: String) -> XCUIElement? {
    let w = app.frame.width
    return q.matching(NSPredicate(format: pred)).allElementsBoundByIndex
      .first { $0.frame.minX >= 0 && $0.frame.maxX <= w + 1 && $0.frame.minY > 90 && $0.frame.maxY < app.frame.height - 130 && $0.isHittable }
  }
  private func closeButton() -> XCUIElement? {
    let w = app.frame.width
    return app.buttons.matching(NSPredicate(format: "label == 'Close' OR label == 'Done'")).allElementsBoundByIndex
      .first { $0.frame.minX >= 0 && $0.frame.maxX <= w + 1 && $0.frame.minY > 30 && $0.isHittable }
  }
  /// Something opened: a pushed page (system back button) or a sheet.
  private func opened() -> Bool {
    if app.navigationBars.buttons.allElementsBoundByIndex.contains(where: { $0.isHittable && $0.frame.minX < 80 }) { return true }
    if app.otherElements["PopoverDismissRegion"].exists { return true }
    if closeButton() != nil { return true }
    return false
  }
  private func reset() {
    for _ in 0..<3 where opened() {
      if app.otherElements["PopoverDismissRegion"].exists || closeButton() != nil {
        if let c = closeButton() { c.tap() } else { app.swipeDown(velocity: .fast) }
      } else if let b = app.navigationBars.buttons.allElementsBoundByIndex.first(where: { $0.isHittable && $0.frame.minX < 80 }) { b.tap() }
      usleep(700_000)
    }
  }
  private func dismissPrompts() {
    let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    for l in ["Not Now", "Don’t Allow", "Don't Allow"] where sb.buttons[l].exists { sb.buttons[l].tap(); sleep(1) }
    for l in ["Close tour", "Close", "Not Now"] { if let e = onScreen(app.buttons, "label == '\(l)'") { e.tap(); sleep(1) } }
  }
  private func signIn() {
    if !app.buttons["Calendar"].waitForExistence(timeout: 8) {
      if app.buttons["Sign in"].exists { app.buttons["Sign in"].tap(); sleep(1) }
      let user = app.textFields.firstMatch
      if user.waitForExistence(timeout: 10) {
        user.tap(); user.typeText("admin")
        let pw = app.secureTextFields.firstMatch
        pw.tap(); pw.typeText("password123\n")
      }
      XCTAssertTrue(app.buttons["Calendar"].waitForExistence(timeout: 40))
    }
    sleep(2); dismissPrompts(); sleep(1); dismissPrompts()
  }

  struct Target { let name: String; let go: () -> Void; let find: () -> XCUIElement? }

  private func targets() -> [Target] {
    [
      Target(name: "calendar-set", go: { [self] in
        tab("Calendar")
        if let d = onScreen(app.buttons, "label BEGINSWITH 'Sunday, December 27'") { d.tap(); usleep(500_000) }
      }, find: { [self] in onScreen(app.buttons, "label BEGINSWITH 'Sunday Service'") }),
      Target(name: "myschedule-card", go: { [self] in tab("My Schedule") },
             find: { [self] in onScreen(app.buttons, "label BEGINSWITH 'Sunday Service' OR label BEGINSWITH 'Wednesday Night'") }),
      Target(name: "admin-team-person", go: { [self] in
        tab("Admin"); if let c = onScreen(app.buttons, "label == 'Team'") { c.tap(); usleep(700_000) }
      }, find: { [self] in onScreen(app.buttons, "label BEGINSWITH 'Example Person'") }),
      Target(name: "admin-requests-card", go: { [self] in
        tab("Admin"); if let c = onScreen(app.buttons, "label == 'Requests'") { c.tap(); usleep(700_000) }
      }, find: { [self] in onScreen(app.buttons, "label CONTAINS 'answered'") }),
      Target(name: "settings-row", go: { [self] in tab("Settings") },
             find: { [self] in onScreen(app.buttons, "label == 'Notifications'") }),
    ]
  }

  enum Speed: String, CaseIterable { case slow, normal, flick }

  private func swipe(on e: XCUIElement, dx: CGFloat, speed: Speed) {
    let start = e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    switch speed {
    case .slow:
      start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: dx * 200, dy: 4)), withVelocity: 400, thenHoldForDuration: 0)
    case .normal:
      start.press(forDuration: 0.03, thenDragTo: start.withOffset(CGVector(dx: dx * 220, dy: 6)), withVelocity: 1500, thenHoldForDuration: 0)
    case .flick:
      start.press(forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: dx * 110, dy: 3)), withVelocity: 3500, thenHoldForDuration: 0)
    }
    usleep(900_000)
  }

  func testCount() {
    app.launch(); signIn()
    let reps = Int(ProcessInfo.processInfo.environment["REPS"] ?? "3") ?? 3
    var total = 0, opens = 0
    // Calibrate: a plain tap on each target must register as opened.
    for t in targets() {
      t.go(); guard let e = t.find() else { print("SWIPE-RESULT calib \(t.name) NOTFOUND"); continue }
      e.tap(); sleep(1); print("SWIPE-RESULT calib \(t.name) tapOpens=\(opened())"); reset()
    }
    for t in targets() {
      for speed in Speed.allCases {
        for dx: CGFloat in [-1, 1] {
          var n = 0, o = 0
          for _ in 0..<reps {
            t.go(); reset()
            guard let e = t.find() else { print("SWIPE-RESULT \(t.name) NOTFOUND"); continue }
            swipe(on: e, dx: dx, speed: speed)
            n += 1; if opened() { o += 1 }
            reset()
          }
          total += n; opens += o
          print("SWIPE-RESULT \(t.name) \(speed.rawValue) \(dx < 0 ? "left" : "right") opened \(o)/\(n)")
        }
      }
    }
    print("SWIPE-RESULT TOTAL opened \(opens)/\(total)")
  }

  /// A second swipe right after the first one lands; an ordinary tap right
  /// after a swipe still opens.
  func testSecondSwipeAndTap() {
    app.launch(); signIn()
    var landed = 0, taps = 0
    for _ in 0..<20 {
      tab("My Schedule")
      app.swipeLeft(velocity: .fast); usleep(150_000); app.swipeLeft(velocity: .fast); usleep(800_000)
      if app.buttons.matching(NSPredicate(format: "label == 'Admin' AND selected == true")).count > 0 { landed += 1 }
    }
    for _ in 0..<10 {
      tab("My Schedule"); app.swipeLeft(velocity: .fast); usleep(300_000); app.swipeRight(velocity: .fast); usleep(300_000)
      if let e = onScreen(app.buttons, "label BEGINSWITH 'Sunday Service' OR label BEGINSWITH 'Wednesday Night'") { e.tap(); usleep(900_000); if opened() { taps += 1 }; reset() }
    }
    print("SWIPE-RESULT second-swipe landed \(landed)/20")
    print("SWIPE-RESULT tap-after-swipe opened \(taps)/10")
  }
}
