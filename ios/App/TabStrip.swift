import SwiftUI
import TapWorshipKit

/// The tabs' pages and the swipe between them.
///
/// Its own view because the pull changes on every frame of a swipe: this body
/// is all that runs then, not the tab bar's and everything else in
/// MainTabView (they shared one view until 2026-12-25).
struct TabStrip: View {
  @Environment(AppModel.self) private var model
  /// In bar order.
  let tabs: [AppTab]
  @Binding var selection: AppTab
  let brandColor: UInt32
  let barHeight: CGFloat
  /// How far the tab bar's top edge has dropped as it slimmed.
  let barSlide: CGFloat

  /// The finger's sideways pull during a tab swipe. A @GestureState, so it
  /// snaps back to 0 by itself when iOS cancels the drag (a row's own swipe
  /// action, a scroll taking over) — a plain @State never heard about the
  /// cancel and left the page stuck off-screen.
  /// Springs back with its own animation, scoped to the pull alone, on the
  /// SAME curve as Admin's half-switch: the pull returning to 0 and the page
  /// moving a width then add up to one glide (a faster spring-back made the
  /// list lurch backwards before it went).
  @GestureState(resetTransaction: Transaction(animation: .smooth(duration: 0.3))) private var pull: CGFloat = 0
  /// A tab swipe is under way (or just ended). Everything under the finger
  /// is disabled meanwhile, so letting go after a sideways drag never opens
  /// the row or card it started on (Dylan 2026-12-22): a Button fires on
  /// release if the finger is still on it, and the card moves WITH the
  /// finger, so it always was. Derived from `touchLock`, which lapses on its
  /// own by the clock — never a latch waiting for an end that might not be
  /// seen (Dylan 2026-12-22: pages ignored taps, the tab bar still worked).
  private var swiping: Bool { swipingFrom != nil }
  /// The tab the swipe's finger is on, while `swiping`. Only that page has
  /// its scrolling turned off: `.scrollDisabled` is an environment value, and
  /// flipped on the whole strip it reached every list cell on all five pages,
  /// twice a swipe (2026-12-25 profile: cell hosting views re-reading their
  /// environment, setScrollEnabled on every page's list). The other pages
  /// can't be scrolled by this touch anyway.
  @State private var swipingFrom: AppTab?
  /// When the swipe's finger last moved. A reference, so the per-frame
  /// writes during a drag don't re-run this body.
  @State private var touchLock = TouchLockBox()
  /// Which way this touch goes (TabSwipe.isSideways), and the touch it
  /// belongs to. Once decided, locked for the rest of the touch (Dylan
  /// 2026-12-22): a sideways swipe doesn't also scroll, a scroll that
  /// drifts sideways never turns into a tab swipe. nil `sideways` = still
  /// too short and slanted to say. `from` is how far across the finger was
  /// when it was decided: the page moves from there, with no jump.
  @State private var lock: (start: CGPoint, sideways: Bool?, from: CGFloat)?
  @State private var width: CGFloat = 400

  /// All the tabs side by side, as one strip: the one on screen and its
  /// neighbours are real, already-loaded pages, so a swipe drags the next tab
  /// in under your finger and release glides the strip one width over. (It
  /// used to swap tabs at release and slide the new one in, which is the
  /// little jump at the end.)
  var body: some View {
    GeometryReader { proxy in
      let w = proxy.size.width
      let index = CGFloat(tabs.firstIndex(of: selection) ?? 0)
      HStack(spacing: 0) {
        ForEach(tabs, id: \.self) { tab in
          page(tab).frame(width: w)
            // The pull moves only the page on screen and its two neighbours,
            // the only ones it can bring into view. Moving the whole strip
            // re-placed every page's views each frame of the drag, and with
            // them every list and screen inside (2026-12-25 profile). Pages
            // further out stay parked; any gap that opens is off-screen.
            .offset(x: isNear(tab, index) ? outerPull : 0)
        }
      }
      .offset(x: -index * w)
      // Hit testing, not .disabled: .disabled is an environment value, and
      // flipping it re-rendered every control on every page at the end of
      // each swipe — the hitch as a fast fling settled (Dylan 2026-12-22).
      .allowsHitTesting(!swiping)
    }
    // Pages off to the side stay hidden; the list still runs under the home
    // indicator area above the tab bar.
    .mask { Rectangle().ignoresSafeArea() }
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    // Swipe left/right on a tab's main screen to move to the next/previous
    // tab, like the web's SwipePager. Off on pushed screens (a set's page,
    // Profile…), where a sideways drag belongs to rows and to Back.
    .simultaneousGesture(
      DragGesture(minimumDistance: 12, coordinateSpace: .global)
        .onChanged { value in
          // Decide this touch's axis once, as soon as it's clear.
          if lock?.start != value.startLocation || lock?.sideways == nil {
            lock = (value.startLocation, TabSwipe.isSideways(value.translation), value.translation.width)
          }
        }
        .updating($pull) { value, pull, _ in
          guard let lock, lock.start == value.startLocation, lock.sideways == true,
                !model.tabSwipePaused(on: selection),
                !model.ownsSideSwipe(at: value.startLocation, dx: lock.from, on: selection, width: width)
          else { return }
          model.tabSwipeAt = Date()
          // Resist at the ends, where there's nothing to go to.
          let dx = value.translation.width - lock.from
          let step = dx < 0 ? 1 : -1
          pull = neighbour(step) == nil && adminStep(step) == nil ? dx * 0.25 : dx
        }
        .onEnded { value in
          touchLock.lock.moved(at: .now, pulled: false)
          // A quick flick can end before any movement settled it.
          let decided = lock?.start == value.startLocation ? lock?.sideways : nil
          let sideways = decided ?? TabSwipe.isSideways(value.translation, ended: true) ?? false
          lock = nil
          guard sideways,
                !model.tabSwipePaused(on: selection),
                !model.ownsSideSwipe(at: value.startLocation, dx: value.translation.width, on: selection, width: width),
                let step = TabSwipe.step(translation: value.translation, predicted: value.predictedEndTranslation)
          else { return }
          model.tabSwipeAt = Date()
          // Inside Admin, its own sections come before the next tab.
          if let section = adminStep(step) {
            // Both halves are already laid out side by side: just glide
            // from wherever the finger left the page.
            withAnimation(.smooth(duration: 0.3)) { model.adminSection = section }
          } else if let next = neighbour(step) {
            // Arriving on Admin from the right lands on its last section.
            // Set it with no animation BEFORE the slide: inside the slide it
            // glided Admin's own pager at the same time as the strip, so the
            // page arrived moving twice.
            if next == .admin {
              let section: AdminSection = step > 0 ? .approvals : (AdminSection.allCases.last ?? .approvals)
              if model.adminSection != section {
                var plain = Transaction()
                plain.disablesAnimations = true
                withTransaction(plain) { model.adminSection = section }
              }
            }
            slide(step: step) { selection = next }
          }
        }
    )
    // Any movement of the pull (its return to 0 included) restarts the
    // lock; touches come back by the clock alone (TouchLock: 0.2 s after
    // letting go, 1.5 s at most if the end is never seen), so a missed end
    // can't leave the pages dead.
    .onChange(of: pull) { _, now in
      touchLock.lock.moved(at: .now, pulled: now != 0)
      // The release too: a finger held still mid-swipe lets the lock lapse,
      // and letting go must still not open the row under it.
      // The page under the finger can't scroll vertically meanwhile; a second
      // swipe that starts on the next page before this one lapses moves it.
      if swipingFrom == nil || (now != 0 && swipingFrom != selection) { swipingFrom = selection }
    }
    .task(id: swiping) {
      guard swiping else { return }
      while !Task.isCancelled {
        // Short naps, not one long sleep: the release shortens the lapse from
        // 1.5 s to 0.2 s, and a sleep sized mid-drag kept the pages dead
        // for the rest of it, so the next swipe right after didn't land.
        let wait = min(0.05, max(0.02, (touchLock.lock.lapses ?? .now).timeIntervalSinceNow))
        try? await Task.sleep(for: .seconds(wait))
        if !touchLock.lock.isLocked(at: .now) {
          swipingFrom = nil
          return
        }
      }
    }
  }

  /// One tab in the strip. Only the tab on screen takes touches and is read
  /// by VoiceOver. Admin gets the pull itself while it's switching between
  /// its own halves, so its header can stay put.
  private func page(_ tab: AppTab) -> some View {
    let on = tab == selection
    return TabPage(tab: tab)
      // Rebuilt when the org's accent changes, so every colour picks it up
      // (they read Brand directly). The tab you're on stays put.
      .id(brandColor)
      .environment(\.tabBarHeight, barHeight)
      .environment(\.tabBarSlide, barSlide)
      .background(Color.twPage)
      .environment(\.tabPull, on && tab == .admin ? innerPull : 0)
      .environment(\.tabPulling, on && tab == .admin && innerPull != 0)
      .environment(\.appTab, tab)
      .environment(\.tabShowing, on)
      .allowsHitTesting(on)
      .accessibilityHidden(!on)
      // No vertical scrolling while the touch is a swipe.
      .scrollDisabled(tab == swipingFrom)
  }

  /// The tab on screen or right next to it.
  private func isNear(_ tab: AppTab, _ index: CGFloat) -> Bool {
    guard let i = tabs.firstIndex(of: tab) else { return false }
    return abs(CGFloat(i) - index) <= 1
  }

  /// The pull goes to Admin's own pager while it has a half to move to in
  /// that direction; otherwise the whole strip moves.
  private var pullsAdminInside: Bool {
    selection == .admin && pull != 0 && adminStep(pull < 0 ? 1 : -1) != nil
  }
  private var innerPull: CGFloat { pullsAdminInside ? pull : 0 }
  private var outerPull: CGFloat { pullsAdminInside ? 0 : pull }

  private func neighbour(_ step: Int) -> AppTab? {
    guard let index = tabs.firstIndex(of: selection) else { return nil }
    let next = index + step
    return tabs.indices.contains(next) ? tabs[next] : nil
  }

  /// Switch tabs and let the new page glide in from the side the finger
  /// came from. The old version slid the old page out first and waited on an
  /// animation's completion to bring the new one in; when that completion
  /// didn't fire (a second swipe, a tab tap mid-slide) the page was left
  /// parked off-screen and the tab looked black. Now nothing waits: the new
  /// page is placed a little to the side and always animates to 0.
  /// The strip glides to the next tab from wherever the finger let go; the
  /// pull springs back on the same curve, so the two add up to one motion.
  private func slide(step: Int, change: () -> Void) {
    withAnimation(.smooth(duration: 0.3)) { change() }
  }

  /// The Admin section a swipe moves to before leaving the tab, if any:
  /// only the first and last sections hand the swipe on to the next tab.
  private func adminStep(_ step: Int) -> AdminSection? {
    guard selection == .admin else { return nil }
    let all = AdminSection.allCases
    guard let index = all.firstIndex(of: model.adminSection) else { return nil }
    let next = index + step
    return all.indices.contains(next) ? all[next] : nil
  }
}

/// One tab's whole page. A view of its own, told only which tab: during a
/// swipe SwiftUI sees the same tab as the frame before and stops there,
/// without even making the page's view again.
private struct TabPage: View {
  let tab: AppTab

  var body: some View {
    switch tab {
    case .calendar: CalendarView()
    case .mySets: MySetsView()
    case .availability: AvailabilityView()
    case .admin: AdminView()
    case .account: AccountView()
    }
  }
}
