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
        // Tap outside a field, or scroll, to put the keyboard away.
        .keyboardDismissal()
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
      .accessibilityHidden(model.signingIn)
      .overlay { SigningInCover() }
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
    // Under the sign-in cover the swap is instant: a cross-fade there can
    // outlast the cover while the tabs first draw, and the sign-in page would
    // show through.
    .animation(model.signingIn ? nil : .smooth, value: model.session?.user.memberships.count ?? -1)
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
  /// Availabilities has a form bar riding above the tab bar, and its + sits
  /// above that; the sparkle rises with it so the two stay level and the
  /// sparkle never covers the bar.
  private var assistantLift: CGFloat {
    selection == .availability ? TabBarMetrics.ridingHeight(false) + TabBarMetrics.gap : 0
  }

  /// The tabs in bar order — the web navbar's order (Calendar, My Schedule,
  /// Availability), Admin only for someone who is one.
  private var tabs: [AppTab] {
    model.isAdminAnywhere
      ? [.calendar, .mySets, .availability, .admin, .account]
      : [.calendar, .mySets, .availability, .account]
  }

  @State private var barHeight: CGFloat = 0
  /// What the pages ignore: the keyboard, while the assistant's chat has it.
  private var keyboardIgnored: SafeAreaRegions { model.assistant.open ? .keyboard : [] }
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
        // While the assistant's chat has the keyboard, the pages and the bar
        // ignore it: the chat lies on top and never moves what's under it.
        .ignoresSafeArea(keyboardIgnored, edges: .bottom)
      // The AI assistant's sparkle, bottom left across from the page's +
      // (Dylan 2026-12-25, option A). It fades with the page it serves.
      AssistantButton()
        .padding(.leading, 20)
        .padding(.bottom, 104 + assistantLift)
        .animation(.smooth(duration: 0.3), value: assistantLift)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
      AppTabBar(items: tabItems, selection: $selection, compact: model.tabBarCompact)
        // Redrawn in the new colour when the org's accent changes.
        .id(model.brandColor)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { h in
          // The full-size height, so pages don't re-lay out as it thins.
          barHeight = max(barHeight, h)
          if model.tabBarCompact { slimBarHeight = h }
        }
        .ignoresSafeArea(keyboardIgnored, edges: .bottom)
      // The assistant's chat, a card lying over the page and the bar. It
      // alone rises with the keyboard.
      if model.assistant.open && model.assistant.ready {
        AssistantPanel(barHeight: barHeight)
          .transition(.move(edge: .bottom).combined(with: .opacity))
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
    .animation(.smooth(duration: 0.3), value: model.assistant.open)
    // The web's page color behind everything, the clock's strip included.
    .background(Color.twPage.ignoresSafeArea())
    // Whether the server has an AI, once per sign-in. Without one (or in a
    // read-only build) nothing of the assistant shows anywhere.
    .task(id: model.session?.user.id) {
      model.assistant.ready = !model.readOnly && model.session != nil ? await model.api.assistantReady() : false
    }
    // The tab on screen, for the assistant; and the tab it asks for.
    .onChange(of: selection, initial: true) { _, tab in model.currentTab = tab }
    // A field left behind on another page or Admin section must not keep the
    // keyboard up. The assistant's chat keeps its own: it lies over the pages
    // and stays put when it moves them.
    .onChange(of: selection) { if !model.assistant.open { Keyboard.dismiss() } }
    .onChange(of: model.adminSection) { if !model.assistant.open { Keyboard.dismiss() } }
    .onChange(of: model.tabRequest) { _, tab in
      guard let tab, tabs.contains(tab) else { model.tabRequest = nil; return }
      model.tabRequest = nil
      withAnimation(.smooth(duration: 0.3)) { selection = tab }
    }
  }

  /// The strip of pages, and what the app does as tabs come and go. The
  /// swipe itself lives in TabStrip, so its frames don't re-run this view.
  private var pages: some View {
    TabStrip(
      tabs: tabs, selection: $selection, brandColor: model.brandColor, barHeight: barHeight,
      barSlide: model.tabBarCompact && slimBarHeight > 0 ? barHeight - slimBarHeight : 0
    )
    .sensoryFeedback(.selection, trigger: selection)
    .task {
      await model.loadOrgs()
      await model.refreshBadges()
    }
    // First the tour (once, for someone new), then the one-time "turn on
    // notifications" ask, a moment after the first signed-in screen settles
    // (and the sign-in cover has gone) — never at launch, never twice, never
    // over the tour.
    .task(id: model.launchSettled && !model.signInCoverShowing) {
      guard model.launchSettled, !model.signInCoverShowing else { return }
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
      if model.tabBarCompact { model.tabBarCompact = false }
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
/// drag that starts on it, in the direction its actions open, is the row's
/// and doesn't switch tabs; the other direction still does. The row
/// reports where it is on screen; a gesture on the row itself never hears
/// the touch, since List hands it straight to the swipe actions.
struct OwnsSideSwipe: ViewModifier {
  @Environment(AppModel.self) private var model
  @Environment(\.appTab) private var tab
  @Environment(\.adminPage) private var section
  let swipe: RowSwipe
  let enabled: Bool
  @State private var id = UUID().uuidString

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
        guard enabled, let tab else { model.sideSwipeZones[id] = nil; return }
        model.sideSwipeZones[id] = (tab, section, frame, swipe)
      }
      .onDisappear { model.sideSwipeZones[id] = nil }
  }
}

extension EnvironmentValues {
  /// Which tab a view lives in (nil outside the tab bar, e.g. in a sheet).
  @Entry var appTab: AppTab? = nil
  /// Which Admin section a view lives in (nil outside Admin).
  @Entry var adminPage: AdminSection? = nil
  /// How tall the floating tab bar is: lists leave that much room at their
  /// end, and a page's + buttons sit just above it.
  @Entry var tabBarHeight: CGFloat = 0
  /// How far the tab bar's top edge has dropped as it slimmed (0 at full
  /// size). Things riding on the bar offset by this, never re-lay out.
  @Entry var tabBarSlide: CGFloat = 0
  /// Whether this view's tab is the one showing (true outside the tab bar).
  @Entry var tabShowing = true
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
  func ownsSideSwipe(_ swipe: RowSwipe, enabled: Bool = true) -> some View {
    modifier(OwnsSideSwipe(swipe: swipe, enabled: enabled))
  }
}

/// Holds the tab strip's TouchLock outside SwiftUI's change tracking.
final class TouchLockBox {
  var lock = TouchLock()
}

enum AppTab: Hashable {
  case mySets, calendar, availability, admin, account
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
