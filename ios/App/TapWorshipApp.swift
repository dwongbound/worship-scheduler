import SwiftUI
import TapWorshipKit

@main
struct TapWorshipApp: App {
  @State private var model = AppModel()
  /// Remote-notification tokens only arrive through a UIKit app delegate.
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

  init() { TW.install() }

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(model)
        // Figtree for every Text that doesn't pick its own style.
        .font(TW.body)
        // The org's accent (brand teal by default), stated outright: touching
        // UIKit's appearance proxies at launch (TW.install) stops the
        // asset-catalog accent from reaching the window on its own.
        .tint(model.accent)
        // Every ProgressView() is the Rotaly "o" turning (RotalyLaunch.swift).
        .progressViewStyle(RotalyProgressStyle())
        .modifier(ThemedWindow())
    }
  }
}

/// Signed out → sign-in. Signed in → the tabs. Nothing else decides which.
struct RootView: View {
  @Environment(AppModel.self) private var model
  /// The brand splash, once per launch, while the first screen loads under it.
  @State private var splash = true
  /// How the launch animation hands its word to the sign-in page.
  @State private var handoff = LaunchHandoff()
  /// The Rotaly launch animation, unless this phone's org has its own name or
  /// icon: then its calm splash (its icon, name, line) shows instead.
  private let rotalyLaunch = Brand.rememberedSplash.customName == nil
    && Brand.rememberedSplash.splashIcon == nil

  var body: some View {
    content
      .overlay {
        if splash {
          if rotalyLaunch {
            // Leaves by itself, then says so.
            RotalyLaunchView { splash = false; model.launchSettled = true }
          } else {
            SplashView().transition(.opacity)
          }
        }
      }
      .environment(handoff)
      // The wheel wears the org's accent once someone is signed in.
      .environment(\.wheelOrgAccent, model.session != nil)
      .task {
        guard !rotalyLaunch else { return }
        try? await Task.sleep(for: .milliseconds(1100))
        withAnimation(.smooth(duration: 0.4)) { splash = false }
        model.launchSettled = true
      }
      // Push: on launch and on every sign-in, re-register a phone that's
      // already allowed (asking is MainTabView's, once).
      .task(id: model.session?.user.id) {
        PushCenter.shared.attach(model)
        await PushCenter.shared.refresh()
      }
  }

  private var content: some View {
    Group {
      switch model.session {
      case nil:
        WelcomeView()
          .transition(.opacity)
      case let session? where session.user.hasNoOrg:
        JoinOrgView()
          .transition(.opacity)
      case _?:
        MainTabView()
          .transition(.opacity)
      }
    }
    .animation(.smooth, value: model.session?.user.memberships.count ?? -1)
  }
}

/// Five tabs at most, which is what a tab bar holds without a "More" list:
/// Calendar, My Schedule, Availability, Account, and Admin for someone who is one
/// (Approvals and Team share it). The web's Create tab stays on the web:
/// generating a schedule is a big-screen job, and the web refuses its review
/// workspace at phone widths too.
struct MainTabView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.scenePhase) private var scenePhase
  // Opens on My Schedule even though Calendar sits first in the bar.
  @State private var selection: AppTab = .mySets

  /// The tabs in bar order — the web navbar's order (Calendar, My Schedule,
  /// Availability), Admin only for someone who is one.
  private var tabs: [AppTab] {
    model.isAdminAnywhere
      ? [.calendar, .mySets, .availability, .admin, .account]
      : [.calendar, .mySets, .availability, .account]
  }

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
  @State private var swiping = false
  /// When the swipe's finger last moved. A reference, so the per-frame
  /// writes during a drag don't re-run this body.
  @State private var touchLock = TouchLockBox()
  /// Which way this touch was decided to go, from its first movement, and
  /// the touch it belongs to. Locked for the rest of the touch (Dylan
  /// 2026-12-22): a sideways swipe doesn't also scroll, a scroll that
  /// drifts sideways never turns into a tab swipe.
  @State private var lock: (start: CGPoint, sideways: Bool)?
  @State private var width: CGFloat = 400
  @State private var barHeight: CGFloat = 0
  /// The bar's slim height, once it has slimmed: barHeight − this is how far
  /// its top edge drops.
  @State private var slimBarHeight: CGFloat = 0
  @State private var askingForPush = false
  /// The guided tour, opened by itself the first time (Tour.firstRun).
  @State private var touring = false
  /// This launch came from a notification or a link: no tour over it.
  @State private var arrivedViaLink = false

  var body: some View {
    // Our own glass tab bar at the bottom (see AppTabBar for why).
    // The bar floats over the pages, so lists scroll on underneath its
    // glass; each page is padded by the bar's height so its last row and its
    // + button still clear it.
    ZStack(alignment: .bottom) {
      pages
        // Every list in the app: an inset-grouped list starts ~35pt below
        // the bar by default, which read as a gap under every title, and
        // its sections sat far apart. One small, even rhythm instead.
        .contentMargins(.top, 8, for: .scrollContent)
        .listSectionSpacing(20)
      // The AI assistant's sparkle, bottom left across from the page's +
      // (Dylan 2026-12-25, option A). It fades with the page it serves.
      AssistantButton(onAdminTab: selection == .admin)
        .padding(.leading, 20)
        .padding(.bottom, 104)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        .allowsHitTesting(!swiping)
      AppTabBar(items: tabItems, selection: $selection, compact: model.tabBarCompact)
        // Redrawn in the new colour when the org's accent changes.
        .id(model.brandColor)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { h in
          // The full-size height, so pages don't re-lay out as it thins.
          barHeight = max(barHeight, h)
          if model.tabBarCompact { slimBarHeight = h }
        }
    }
    // Anything popped up over the app (a sheet, a drawer, the + menu) takes
    // the focus: everything behind it softens and dims.
    .blur(radius: model.backdropFocused ? 6 : 0)
    .overlay {
      if model.backdropFocused {
        Color.black.opacity(0.12).ignoresSafeArea().allowsHitTesting(false)
      }
    }
    .animation(.easeOut(duration: 0.25), value: model.backdropFocused)
    // The + menu's options, drawn above the softened page (see AddMenuButton).
    .overlay {
      if let menu = model.addMenu {
        AddMenuOverlay(options: menu, bottomInset: barHeight, anchor: model.addMenuAnchor)
      }
    }
    // The web's page color behind everything, the clock's strip included.
    .background(Color.twPage.ignoresSafeArea())
    // Whether the assistant can be offered: asked again on an org switch.
    .task(id: model.adminOrgID) {
      guard let orgId = model.adminOrgID, model.isAdminAnywhere else { model.assistantReady = false; return }
      model.assistantReady = AssistantDemo.on ? true : await model.api.assistantReady(orgId: orgId)
    }
  }

  /// All the tabs side by side, as one strip: the one on screen and its
  /// neighbours are real, already-loaded pages, so a swipe drags the next tab
  /// in under your finger and release glides the strip one width over. (It
  /// used to swap tabs at release and slide the new one in, which is the
  /// little jump at the end.)
  private var pages: some View {
    GeometryReader { proxy in
      let w = proxy.size.width
      let index = CGFloat(tabs.firstIndex(of: selection) ?? 0)
      HStack(spacing: 0) {
        ForEach(tabs, id: \.self) { tab in
          page(tab).frame(width: w)
        }
      }
      .offset(x: -index * w + outerPull)
      // Hit testing, not .disabled: .disabled is an environment value, and
      // flipping it re-rendered every control on every page at the end of
      // each swipe — the hitch as a fast fling settled (Dylan 2026-12-22).
      .allowsHitTesting(!swiping)
      // And no vertical scrolling while the touch is a swipe.
      .scrollDisabled(swiping)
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
          // A new touch: decide its axis once, here.
          if lock?.start != value.startLocation {
            lock = (value.startLocation, TabSwipe.isSideways(start: value.startLocation, translation: value.translation))
          }
        }
        .updating($pull) { value, pull, _ in
          let sideways = lock?.start == value.startLocation
            ? lock?.sideways ?? false
            : TabSwipe.isSideways(start: value.startLocation, translation: value.translation)
          guard sideways,
                !model.tabSwipePaused(on: selection),
                !model.ownsSideSwipe(at: value.startLocation, on: selection, width: width)
          else { return }
          model.tabSwipeAt = Date()
          // Resist at the ends, where there's nothing to go to.
          let dx = value.translation.width
          let step = dx < 0 ? 1 : -1
          pull = neighbour(step) == nil && adminStep(step) == nil ? dx * 0.25 : dx
        }
        .onEnded { value in
          touchLock.lock.moved(at: .now, pulled: false)
          let locked = lock?.start == value.startLocation && lock?.sideways == true
          lock = nil
          guard locked,
                !model.tabSwipePaused(on: selection),
                !model.ownsSideSwipe(at: value.startLocation, on: selection, width: width),
                let step = TabSwipe.step(
                  start: value.startLocation,
                  translation: value.translation,
                  predicted: value.predictedEndTranslation,
                  locked: true
                )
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
      if !swiping { swiping = true }
    }
    .task(id: swiping) {
      guard swiping else { return }
      while !Task.isCancelled {
        let wait = max(0.02, (touchLock.lock.lapses ?? .now).timeIntervalSinceNow)
        try? await Task.sleep(for: .seconds(wait))
        if !touchLock.lock.isLocked(at: .now) {
          swiping = false
          return
        }
      }
    }
    .sensoryFeedback(.selection, trigger: selection)
    .task {
      await model.refreshAdminOrgs()
      await model.refreshBadges()
    }
    // First the tour (once, for someone new), then the one-time "turn on
    // notifications" ask, a moment after the first signed-in screen settles
    // — never at launch, never twice, never over the tour.
    .task(id: model.launchSettled) {
      guard model.launchSettled else { return }
      try? await Task.sleep(for: .seconds(0.8))
      guard !Task.isCancelled, !openTourIfNew() else { return }
      await askForPushIfNeeded()
    }
    // The tour this screen opened has closed: now the notifications ask.
    .onChange(of: touring) { _, open in
      if !open { Task { await askForPushIfNeeded() } }
    }
    .sheet(isPresented: $askingForPush) { PushPromptSheet().backdropFocus() }
    .guidedTour(isPresented: $touring, isAdmin: model.isAdminAnywhere)
    // A tapped notification: go to its tab (Calendar opens a set itself).
    .onChange(of: model.pendingDestination, initial: true) { _, destination in
      guard let destination else { return }
      arrivedViaLink = true
      model.pendingDestination = nil
      switch destination {
      case .set(let id): selection = .calendar; model.openSetID = id
      case .availability: selection = .availability
      case .mySchedule: selection = .mySets
      case .approvals:
        guard tabs.contains(.admin) else { break }
        model.adminSection = .approvals
        selection = .admin
      }
    }
    // Badges follow what you just did on a tab, and catch up on return.
    .onChange(of: selection) {
      // A new tab starts at its top, so the bar starts full size.
      model.tabBarCompact = false
      Task { await model.refreshBadges() }
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active { Task { await model.refreshBadges() } }
      // Leaving the app: the icon shows what the tabs showed.
      if phase == .background { PushCenter.shared.setIconBadge(model.appBadge) }
    }
    // The home-screen icon follows the tab badges as they load and change
    // (things done on the website correct it the next time the app opens).
    .onChange(of: model.appBadge) { _, count in
      PushCenter.shared.setIconBadge(count)
    }
  }

  /// The one-time "turn on notifications" ask.
  private func askForPushIfNeeded() async {
    guard !model.readOnly, !UserDefaults.standard.bool(forKey: PushCenter.askedKey),
          await PushCenter.shared.status() == .notDetermined else { return }
    try? await Task.sleep(for: .seconds(2))
    guard !Task.isCancelled, !touring else { return }
    askingForPush = true
  }

  /// Opens the tour over the Calendar if this is someone's first time
  /// (Tour.firstRun), remembering it either way. True when it opened.
  private func openTourIfNew() -> Bool {
    guard let user = model.session?.user else { return false }
    let defaults = UserDefaults.standard
    let key = Tour.seenKey(userID: user.id)
    switch Tour.firstRun(
      seen: defaults.bool(forKey: key),
      signedInBeforeTour: defaults.string(forKey: Tour.updatedUserKey) == user.id,
      hasOrg: !user.hasNoOrg,
      openedFromLink: arrivedViaLink,
      somethingShowing: model.backdropFocused || model.openSetID != nil || askingForPush
    ) {
    case .open:
      defaults.set(true, forKey: key)
      selection = .calendar
      withoutSystemSlide { touring = true }
      return true
    case .markSeen:
      defaults.set(true, forKey: key)
      return false
    case .notNow, .done:
      return false
    }
  }

  @ViewBuilder private func tabContent(_ tab: AppTab) -> some View {
    switch tab {
    case .calendar: CalendarView()
    case .mySets: MySetsView()
    case .availability: AvailabilityView()
    case .admin: AdminView()
    case .account: AccountView()
    }
  }

  /// One tab in the strip. Only the tab on screen takes touches and is read
  /// by VoiceOver. Admin gets the pull itself while it's switching between
  /// its own halves, so its header can stay put.
  private func page(_ tab: AppTab) -> some View {
    let on = tab == selection
    return tabContent(tab)
      // Rebuilt when the org's accent changes, so every colour picks it up
      // (they read Brand directly). The tab you're on stays put.
      .id(model.brandColor)
      .environment(\.tabBarHeight, barHeight)
      .environment(\.tabBarSlide, model.tabBarCompact && slimBarHeight > 0 ? barHeight - slimBarHeight : 0)
      .background(Color.twPage)
      .environment(\.tabPull, on && tab == .admin ? innerPull : 0)
      .environment(\.tabPulling, on && tab == .admin && innerPull != 0)
      .environment(\.appTab, tab)
      .allowsHitTesting(on)
      .accessibilityHidden(!on)
  }

  /// The pull goes to Admin's own pager while it has a half to move to in
  /// that direction; otherwise the whole strip moves.
  private var pullsAdminInside: Bool {
    selection == .admin && pull != 0 && adminStep(pull < 0 ? 1 : -1) != nil
  }
  private var innerPull: CGFloat { pullsAdminInside ? pull : 0 }
  private var outerPull: CGFloat { pullsAdminInside ? 0 : pull }

  private var tabItems: [AppTabBar.Item] {
    tabs.map { tab in
      switch tab {
      case .calendar: AppTabBar.Item(tab: tab, title: "Calendar", systemImage: "calendar", badge: 0)
      case .mySets: AppTabBar.Item(tab: tab, title: "My Schedule", systemImage: "music.note.list", badge: model.swapBadge)
      case .availability: AppTabBar.Item(tab: tab, title: "Availability", systemImage: "calendar.badge.clock", badge: model.availabilityBadge)
      case .admin: AppTabBar.Item(tab: tab, title: "Admin", systemImage: "shield.lefthalf.filled", badge: model.adminBadge)
      case .account: AppTabBar.Item(tab: tab, title: "Settings", systemImage: "gearshape", badge: 0)
      }
    }
  }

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

/// Marks a pushed screen: while it's showing in the tab on screen, swiping
/// sideways doesn't switch tabs (it's for its rows, and for Back).
struct PausesTabSwipe: ViewModifier {
  @Environment(AppModel.self) private var model
  @Environment(\.appTab) private var tab
  func body(content: Content) -> some View {
    content
      .onAppear { if let tab { model.tabSwipePauses[tab, default: 0] += 1 } }
      .onDisappear { if let tab { model.tabSwipePauses[tab] = max(0, (model.tabSwipePauses[tab] ?? 0) - 1) } }
  }
}

/// Marks a row whose own sideways swipe does something (swipe actions): a
/// drag that starts on it is the row's, and doesn't switch tabs. The row
/// reports where it is on screen; a gesture on the row itself never hears
/// the touch, since List hands it straight to the swipe actions.
struct OwnsSideSwipe: ViewModifier {
  @Environment(AppModel.self) private var model
  @Environment(\.appTab) private var tab
  let enabled: Bool
  @State private var id = UUID().uuidString

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
        guard enabled, let tab else { model.sideSwipeZones[id] = nil; return }
        model.sideSwipeZones[id] = (tab, frame)
      }
      .onDisappear { model.sideSwipeZones[id] = nil }
  }
}

extension EnvironmentValues {
  /// Which tab a view lives in (nil outside the tab bar, e.g. in a sheet).
  @Entry var appTab: AppTab? = nil
  /// How tall the floating tab bar is: lists leave that much room at their
  /// end, and a page's + buttons sit just above it.
  @Entry var tabBarHeight: CGFloat = 0
  /// How far the tab bar's top edge has dropped as it slimmed (0 at full
  /// size). Things riding on the bar offset by this, never re-lay out.
  @Entry var tabBarSlide: CGFloat = 0
  /// The tab swipe's sideways pull, for a page that moves only part of itself.
  @Entry var tabPull: CGFloat = 0
  /// Whether `tabPull` is non-zero: for views that only care that a swipe
  /// is under way, so they don't re-run on every frame of it.
  @Entry var tabPulling = false
  /// How much of an Admin section's top the floating Admin header covers.
  @Entry var adminTopInset: CGFloat = 0
}

/// Starts an Admin section's own screen below the floating Admin header. On
/// the section's root only: a screen pushed over it takes the full height.
private struct AdminHeaderInset: ViewModifier {
  @Environment(\.adminTopInset) private var inset
  func body(content: Content) -> some View {
    content.safeAreaInset(edge: .top, spacing: 0) { Color.clear.frame(height: inset) }
  }
}

extension View {
  func pausesTabSwipe() -> some View { modifier(PausesTabSwipe()) }
  func adminHeaderInset() -> some View { modifier(AdminHeaderInset()) }
  /// `enabled: false` when the row has no swipe actions right now (read-only).
  func ownsSideSwipe(_ enabled: Bool = true) -> some View { modifier(OwnsSideSwipe(enabled: enabled)) }
}

/// Holds the tab strip's TouchLock outside SwiftUI's change tracking.
final class TouchLockBox {
  var lock = TouchLock()
}

enum AppTab: Hashable {
  case mySets, calendar, availability, admin, account
}

/// When a finished drag counts as "go to the next tab". Kept separate from
/// the view so the thresholds read in one place.
enum TabSwipe {
  /// Sideways must beat vertical by this much, so a scroll that drifts
  /// sideways stays a scroll (the web's AXIS_RATIO).
  static let axisRatio: CGFloat = 2
  /// A deliberate pull, or a shorter flick that would have carried this far.
  static let distance: CGFloat = 90
  static let flickDistance: CGFloat = 180
  /// Drags starting this close to the left edge belong to the system's
  /// back-swipe in a pushed screen.
  static let edgeGuard: CGFloat = 24

  /// Early in a drag: sideways enough, and not from the back-swipe edge.
  static func isSideways(start: CGPoint, translation: CGSize) -> Bool {
    start.x >= edgeGuard && abs(translation.width) > abs(translation.height) * axisRatio
  }

  /// +1 for the next tab (finger moved left), -1 for the previous, nil if
  /// the drag wasn't a tab swipe.
  /// `locked`: the touch was already decided sideways, so a later vertical
  /// wobble doesn't cancel it.
  static func step(start: CGPoint, translation: CGSize, predicted: CGSize, locked: Bool = false) -> Int? {
    if start.x < edgeGuard { return nil }
    let dx = translation.width, dy = translation.height
    guard locked || abs(dx) > abs(dy) * axisRatio else { return nil }
    guard abs(dx) >= distance || abs(predicted.width) >= flickDistance else { return nil }
    return dx < 0 ? 1 : -1
  }
}

#Preview("Tabs · member") {
  MainTabView()
    .environment(AppModel.fullPreview())
}

#Preview("Tabs · admin") {
  MainTabView()
    .environment(AppModel.adminPreview())
}

/// Light, dark, or whatever the phone is set to (the default), chosen on the
/// Account tab and remembered on this device. Mirrors the web's theme switch
/// (lib/theme.ts: light / dark / system).
enum AppTheme: String, CaseIterable, Identifiable {
  case system, light, dark
  static let storageKey = "appearance.theme"
  var id: String { rawValue }

  var title: String {
    switch self {
    case .system: "Device"
    case .light: "Light"
    case .dark: "Dark"
    }
  }

  /// nil = follow the device.
  var colorScheme: ColorScheme? {
    switch self {
    case .system: nil
    case .light: .light
    case .dark: .dark
    }
  }
}

/// Applies the chosen theme to the whole app, sheets included.
struct ThemedWindow: ViewModifier {
  @AppStorage(AppTheme.storageKey) private var theme = AppTheme.system
  func body(content: Content) -> some View {
    content
      .preferredColorScheme(theme.colorScheme)
      .animation(.smooth(duration: 0.3), value: theme)
  }
}
