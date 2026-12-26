import XCTest

/// Measurement only, never committed. The same count as SwipeTests, but
/// definite and quicker:
/// - every look at the screen is ONE accessibility snapshot searched in
///   memory (each `isHittable`/`frame` on a query was a round trip);
/// - each swipe reports exactly what it opened (the new screen's title), or
///   "none", and where it landed, instead of a yes/no guess;
/// - TARGETS (comma list) picks screens, so two simulators split the work.
final class FastSwipeTests: XCTestCase {
  var app: XCUIApplication!

  override func setUp() {
    continueAfterFailure = true
    app = XCUIApplication()
    app.launchEnvironment["TAPWORSHIP_API_URL"] = "http://localhost:3100"
    app.launchArguments += ["-appearance.theme", "light"]
  }

  // MARK: one snapshot per look

  struct Node { let type: XCUIElement.ElementType; let label: String; let frame: CGRect; let selected: Bool; let header: Bool }

  private func look() -> [Node] {
    guard let root = try? app.snapshot() else { return [] }
    var out: [Node] = []
    func walk(_ s: XCUIElementSnapshot) {
      out.append(Node(type: s.elementType, label: s.label, frame: s.frame, selected: s.isSelected,
                      header: s.elementType == .staticText && s.frame.minY < 200))
      s.children.forEach(walk)
    }
    walk(root)
    return out
  }
  private var size: CGSize { app.frame.size }
  /// On screen, inside the page (below the header area, above the tab bar).
  private func inPage(_ n: Node) -> Bool {
    n.frame.minX >= 0 && n.frame.maxX <= size.width + 1 && n.frame.minY > 90 && n.frame.maxY < size.height - 130
  }
  private func tap(_ f: CGRect) {
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.midX, dy: f.midY)).tap()
  }
  private func button(_ nodes: [Node], _ match: (String) -> Bool, page: Bool = true) -> Node? {
    nodes.first { $0.type == .button && match($0.label) && (!page || inPage($0)) }
  }
  private func tabBar(_ name: String, _ nodes: [Node]) -> Node? {
    nodes.first { $0.type == .button && $0.label == name && $0.frame.minY > size.height - 140 }
  }

  /// What is open over the tabs, by its close/back control, named by the
  /// nearest title: nil = nothing.
  private func openedTitle(_ nodes: [Node]) -> String? {
    let close = nodes.first { $0.type == .button && ($0.label == "Close" || $0.label == "Done") && $0.frame.minY > 30 && $0.frame.minY < 200 }
    let back = nodes.first { $0.type == .button && $0.frame.minX < 80 && $0.frame.minY < 200 && $0.label == "Back" }
    guard close != nil || back != nil else { return nil }
    let title = nodes.first { ($0.type == .staticText || $0.type == .other) && $0.frame.minY > 30 && $0.frame.minY < 220 && !$0.label.isEmpty && $0.label != "Close" }
    return title?.label ?? "untitled"
  }
  private func whereAmI(_ nodes: [Node]) -> String {
    let tab = nodes.first { $0.type == .button && $0.selected && $0.frame.minY > size.height - 140 }?.label ?? "?"
    let section = nodes.first { $0.type == .button && $0.selected && $0.frame.minY < 300 && $0.frame.minY > 150 }?.label
    return section.map { "\(tab)›\($0)" } ?? tab
  }
  private func closeAll() {
    for _ in 0..<3 {
      let n = look()
      guard openedTitle(n) != nil else { return }
      if let c = n.first(where: { $0.type == .button && ($0.label == "Close" || $0.label == "Done" || $0.label == "Back") && $0.frame.minY < 200 }) { tap(c.frame) }
      else { app.swipeDown(velocity: .fast) }
      usleep(600_000)
    }
  }
  private func dismissPrompts() {
    let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    for l in ["Not Now", "Don’t Allow", "Don't Allow"] where sb.buttons[l].exists { sb.buttons[l].tap(); sleep(1) }
    let n = look()
    for l in ["Close tour", "Close", "Not Now"] { if let e = button(n, { $0 == l }, page: false), e.frame.minY > 30 { tap(e.frame); sleep(1) } }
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

  // MARK: targets

  struct Target { let name: String; let tab: String; let section: String?; let day: String?; let item: (String) -> Bool }

  private let all: [Target] = [
    Target(name: "calendar-set", tab: "Calendar", section: nil, day: "Sunday, December 27", item: { $0.hasPrefix("Sunday Service") }),
    Target(name: "myschedule-card", tab: "My Schedule", section: nil, day: nil, item: { $0.hasPrefix("Sunday Service") || $0.hasPrefix("Wednesday Night") }),
    Target(name: "admin-team-person", tab: "Admin", section: "Team", day: nil, item: { $0.hasPrefix("Example Person") }),
    Target(name: "admin-requests-card", tab: "Admin", section: "Requests", day: nil, item: { $0.contains("answered") }),
    Target(name: "settings-row", tab: "Settings", section: nil, day: nil, item: { $0 == "Notifications" }),
  ]

  /// Gets to the target's screen and returns the item's frame.
  private func go(_ t: Target) -> CGRect? {
    closeAll()
    var n = look()
    if let b = tabBar(t.tab, n) { tap(b.frame); usleep(500_000); n = look() }
    if let s = t.section, let b = n.first(where: { $0.type == .button && $0.label == s && $0.frame.minY < 300 && $0.frame.minY > 150 }) {
      tap(b.frame); usleep(500_000); n = look()
    }
    if let d = t.day, let b = button(n, { $0.hasPrefix(d) }) { tap(b.frame); usleep(400_000); n = look() }
    return button(n, t.item)?.frame
  }

  enum Speed: String, CaseIterable { case slow, normal, flick }

  private func swipe(at f: CGRect, dx: CGFloat, speed: Speed) {
    let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.midX, dy: f.midY))
    switch speed {
    case .slow: start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: dx * 200, dy: 4)), withVelocity: 400, thenHoldForDuration: 0)
    case .normal: start.press(forDuration: 0.03, thenDragTo: start.withOffset(CGVector(dx: dx * 220, dy: 6)), withVelocity: 1500, thenHoldForDuration: 0)
    case .flick: start.press(forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: dx * 110, dy: 3)), withVelocity: 3500, thenHoldForDuration: 0)
    }
    usleep(900_000)  // a sheet takes ~0.5 s to show
  }

  func testCount() {
    app.launch(); signIn()
    let env = ProcessInfo.processInfo.environment
    let reps = Int(env["REPS"] ?? "4") ?? 4
    let pick = env["TARGETS"].map { Set($0.split(separator: ",").map(String.init)) }
    let targets = all.filter { pick?.contains($0.name) ?? true }
    var total = 0, opens = 0
    for t in targets {
      // Calibrate: a plain tap must open something, or the count means nothing.
      if let f = go(t) { tap(f); sleep(1); print("SWIPE-RESULT calib \(t.name) tap opens \(openedTitle(look()) ?? "NOTHING")") }
      else { print("SWIPE-RESULT calib \(t.name) NOTFOUND") }
      for speed in Speed.allCases {
        for dx: CGFloat in [-1, 1] {
          var o = 0, n = 0, what: [String] = []
          for _ in 0..<reps {
            guard let f = go(t) else { what.append("notfound"); continue }
            swipe(at: f, dx: dx, speed: speed)
            let after = look()
            n += 1
            if let title = openedTitle(after) { o += 1; what.append("OPENED \(title) on \(whereAmI(after))") }
            else { what.append("→\(whereAmI(after))") }
          }
          total += n; opens += o
          print("SWIPE-RESULT \(t.name) \(speed.rawValue) \(dx < 0 ? "left" : "right") opened \(o)/\(n) [\(what.joined(separator: "; "))]")
        }
      }
    }
    print("SWIPE-RESULT TOTAL opened \(opens)/\(total)")
  }
}
