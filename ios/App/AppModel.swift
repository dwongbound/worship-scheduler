import Foundation
import Observation
import SwiftUI
import TapWorshipKit

/// Who is signed in, and the one API client every screen shares.
///
/// A 401 from ANY request lands in `handle(_:)`, which signs out — the token
/// expired, was revoked by a secret rotation, or its account is gone, and in
/// every case the only way forward is the sign-in screen.
/// The two things an admin does from a phone, as one tab.
enum AdminSection: String, CaseIterable, Identifiable {
  case approvals = "Approvals"
  case team = "Team"
  case chats = "Sets"
  case requests = "Requests"
  var id: String { rawValue }
}

@MainActor
@Observable
final class AppModel {
  private(set) var session: MobileSession?
  /// The launch animation (or splash) has gone and the first screen is up.
  var launchSettled = false
  private let store: SessionStore
  let api: APIClient

  init(store: SessionStore = SessionStore(), baseURL: URL = AppConfig.baseURL) {
    self.store = store
    self.assistant = AssistantModel()
    let saved = store.load()
    let live = saved.flatMap { $0.isExpired() ? nil : $0 }
    if saved != nil && live == nil { store.clear() }
    if let live { store.remember(live) }
    self.session = live
    // The guided tour opens by itself for someone new (Tour.firstRun). On the
    // first launch of a build with the tour, whoever is already signed in is
    // updating, not new.
    // Remembered, so a first launch cut short still counts.
    let defaults = UserDefaults.standard
    if !defaults.bool(forKey: Tour.installedKey) {
      defaults.set(true, forKey: Tour.installedKey)
      if let id = live?.user.id { defaults.set(id, forKey: Tour.updatedUserKey) }
    }
    // The client reads the token through the store rather than capturing it,
    // so signing in or out never needs a new client.
    self.api = APIClient(baseURL: baseURL, readOnly: AppConfig.readOnly, token: { store.load()?.token })
    assistant.app = self
  }

  /// For previews: a model that is already signed in and never touches the
  /// Keychain's real entry.
  init(previewSession: MobileSession?, api: APIClient) {
    self.store = SessionStore()
    self.assistant = AssistantModel()
    self.session = previewSession
    self.api = api
    assistant.app = self
  }

  // ── The full-screen loader while signing in (SigningInCover) ──

  /// When the current sign-in began waiting; nil when none is under way.
  private(set) var signingInSince: Date?
  var signingIn: Bool { signingInSince != nil }
  private var signInTask: Task<Void, Never>?
  /// The loader is still on screen, its fade out included. Longer than
  /// `signingIn`: SigningInCover clears it once it has really gone.
  var signInCoverShowing = false

  /// Runs a sign-in (or sign-up) under the full-screen loader. `work` shows
  /// its own errors on the form, which is back the moment it returns.
  func runSignIn(_ work: @escaping @MainActor () async -> Void) {
    guard !signingIn else { return }
    signingInSince = .now
    signInCoverShowing = true
    signInTask = Task {
      await work()
      // Signed in: hold the loader while the app's first screen draws
      // underneath, so it fades onto a finished page.
      if session != nil { try? await Task.sleep(for: .milliseconds(500)) }
      signingInSince = nil
      signInTask = nil
    }
  }

  /// Back from Google's sheet: the time spent there isn't the app being slow.
  func restartSignInWait() {
    if signingIn { signingInSince = .now }
  }

  /// The loader's Back: stop waiting and show the form again. The work sees
  /// its task cancelled and says nothing.
  func giveUpSignIn() { signInTask?.cancel() }

  func signIn(username: String, password: String) async throws {
    let session = try await api.signIn(username: username, password: password)
    store.save(session)
    self.session = session
  }

  /// Google or Apple. A `nameConflicts` error comes back to the caller, which
  /// asks the person and may call again with `allowDuplicateName`.
  func socialSignIn(
    _ provider: SocialProvider,
    idToken: String,
    name: String? = nil,
    allowDuplicateName: Bool = false
  ) async throws {
    let session = try await api.socialSignIn(
      provider: provider, idToken: idToken, name: name, allowDuplicateName: allowDuplicateName
    )
    store.save(session)
    self.session = session
  }

  /// Redeem an org key. The token's memberships are only hints, so the new
  /// one is added to the saved session here rather than minting a new token.
  /// After a name change on Profile, so Account shows it without signing in
  /// again (the token's name is only a hint; the server already has it).
  func renameSession(to name: String) {
    guard let current = session else { return }
    let updated = MobileSession(
      token: current.token,
      expiresAt: current.expiresAt,
      user: SessionUser(id: current.user.id, name: name, email: current.user.email, memberships: current.user.memberships)
    )
    store.save(updated)
    session = updated
  }

  @discardableResult
  func joinOrg(key: String) async throws -> ApiOrgRef {
    let org = try await api.joinOrg(key: key)
    guard let current = session else { return org }
    var memberships = current.user.memberships
    if !memberships.contains(where: { $0.orgId == org.id }) {
      memberships.append(SessionMembership(orgId: org.id, isAdmin: false))
    }
    let updated = MobileSession(
      token: current.token,
      expiresAt: current.expiresAt,
      user: SessionUser(id: current.user.id, name: current.user.name, email: current.user.email, memberships: memberships)
    )
    store.save(updated)
    session = updated
    return org
  }

  /// Gone for good. Signs out only once the server has said yes.
  func deleteAccount(confirm: String) async throws {
    try await api.deleteAccount(confirm: confirm)
    signOut()
  }

  func signOut() {
    // Before the session goes: this phone stops getting their notifications.
    if let bearer = store.load()?.token {
      PushCenter.shared.unregister(bearer: bearer, baseURL: api.baseURL)
    }
    pendingDestination = nil
    openSetID = nil
    assistant.forget()
    orgsLoad?.cancel()
    orgsLoad = nil
    store.clear()
    session = nil
    myOrgs = []
    chooseViewOrg(nil)
    adminOrgs = nil
    adminOrgID = nil
    pendingApprovals = 0
    approvalsByOrg = nil
    swapBadge = 0
    availabilityBadge = 0
    PushCenter.shared.setIconBadge(0)
    adminSection = .approvals
    approvalsPath = []
  }

  // MARK: Admin

  /// The orgs I administer, by name, from GET /api/me. nil until loaded; the
  /// token's own `isAdmin` hints decide the tabs until then, so they don't
  /// pop in a beat after launch.
  /// A read-only preview of production: screens hide what would write.
  var readOnly: Bool { api.readOnly }

  /// How many pushed screens are showing in each tab. Tab swipes are off
  /// only while the tab on screen has one: every tab stays loaded side by
  /// side, so a set left open in My Schedule used to switch swiping off on
  /// Calendar and everywhere else too (Dylan 2026-12-11).
  var tabSwipePauses: [AppTab: Int] = [:]
  /// How many pop-ups (sheets, drawers) are up; while any is, the page
  /// behind them softens. See `.backdropFocus()`.
  var focusedPopups = 0
  /// The + menu's options while it's open, drawn over the page by MainTabView.
  var addMenu: [AddMenuButton.Option]?
  /// The tapped +'s frame on screen, so the menu's × lands exactly on it
  /// wherever the page put it.
  var addMenuAnchor: CGRect?
  var backdropFocused: Bool { focusedPopups > 0 || addMenu != nil }
  /// Where a tapped push notification wants to go, until a screen takes it.
  /// MainTabView takes it, picks the tab, and hands a set on to the Calendar
  /// through `openSetID` (every tab is mounted, so the Calendar mustn't take
  /// it first).
  var pendingDestination: PushDestination?
  /// A set the Calendar should push, from a tapped notification.
  var openSetID: String?
  /// The tab bar's thin, icons-only look while the page scrolls down.
  var tabBarCompact = false
  /// Follows any list's scroll: down shrinks the bar, up or the top grows it.
  func scrolled(from old: CGFloat, to new: CGFloat) {
    let compact: Bool
    if new < 24 { compact = false }
    else if new - old > 4 { compact = true }
    else if old - new > 4 { compact = false }
    else { return }
    if compact != tabBarCompact { tabBarCompact = compact }
  }
  /// Where rows with their own swipe actions sit on screen, per tab. A tab
  /// swipe that starts inside one belongs to the row, not the tab bar.
  /// When a sideways tab swipe last moved. The finger lifting at the end of a
  /// swipe can land as a tap on whatever is under it on the new page (a day
  /// on the Availabilities grid opened its drawer); taps that soon after a
  /// swipe are ignored.
  @ObservationIgnored var tabSwipeAt: Date?
  var justSwiped: Bool { tabSwipeAt.map { Date().timeIntervalSince($0) < 0.6 } ?? false }
  @ObservationIgnored var sideSwipeZones: [String: (tab: AppTab, section: AdminSection?, frame: CGRect, swipe: RowSwipe)] = [:]
  /// Matched on height only: the frame is the row's content, but a list row
  /// (and its swipe) spans the screen's width. The padding covers the row's
  /// own insets above and below its content.
  /// Rows parked off to the side (Admin's other sections) don't count: by
  /// section, since a List row's frame isn't told when its section slides
  /// away, and a stale Team row held every swipe on Requests (which then
  /// opened the card under the finger).
  /// Only in the direction the row's actions open (`dx` < 0 = to the left).
  func ownsSideSwipe(at point: CGPoint, dx: CGFloat, on tab: AppTab, width: CGFloat) -> Bool {
    sideSwipeZones.values.contains {
      $0.tab == tab && ($0.section == nil || $0.section == adminSection) && $0.swipe.owns(dx: dx) && $0.frame.maxX > 0 && $0.frame.minX < width
        && point.y >= $0.frame.minY - 12 && point.y <= $0.frame.maxY + 12
    }
  }
  func tabSwipePaused(on tab: AppTab) -> Bool { (tabSwipePauses[tab] ?? 0) > 0 }

  private(set) var adminOrgs: [ApiMyOrg]?
  /// Which org the admin tabs are looking at. Shared, so switching on one
  /// tab switches the other — two tabs on two orgs would read as a bug.
  var adminOrgID: String?
  /// The Admin tab's badge.
  var pendingApprovals = 0
  /// My Schedule's badge: open covers in a role I play + swap requests to me.
  var swapBadge = 0
  /// Availability's badge: requests I still owe an answer to.
  var availabilityBadge = 0
  /// The home-screen icon's number: exactly the tab badges added up, so the
  /// icon and the tabs can't disagree (MainTabView sets it on the icon).
  var appBadge: Int {
    AppBadge.total(swaps: swapBadge, availabilityOwed: availabilityBadge, approvals: adminBadge)
  }
  /// Pending approvals per org I administer (nil on a site without it).
  var approvalsByOrg: [String: Int]?
  /// The Admin tab's badge: approvals in EVERY org I administer, the rule
  /// each push uses, so tab and icon agree. The section switch keeps the
  /// shown org's own count (`pendingApprovals`).
  var adminBadge: Int { AppBadge.approvals(byOrg: approvalsByOrg, shownOrg: pendingApprovals) }
  /// Which half of the Admin tab is showing.
  var adminSection = AdminSection.approvals
  /// How many people the Team list holds, for the Admin header's count.
  var adminPeopleCount: Int?
  /// An approval opened full screen: the Admin header steps aside for it
  /// (Dylan 2026-12-21: the detail sat under the title, menu and switch).
  var approvalsPath: [String] = []
  /// An approval is open over Approvals, so the Admin header steps aside.
  var adminPushed: Bool { adminSection == .approvals && !approvalsPath.isEmpty }
  /// The Team list's search field is open in place of its team chips.
  var teamSearchOpen = false
  /// A member's page is pushed over the Team list (the assistant steps aside).
  var teamPushed = false
  /// The AI assistant: its conversation, and its hold on the screen
  /// (AssistantModel.swift). Shows nowhere unless the server has an AI.
  let assistant: AssistantModel
  /// The tab on screen, kept by MainTabView, for the assistant to read.
  var currentTab = AppTab.mySets
  /// A tab the assistant wants on screen; MainTabView switches and clears it.
  var tabRequest: AppTab?

  var isAdminAnywhere: Bool {
    if let adminOrgs { return !adminOrgs.isEmpty }
    return session?.user.memberships.contains(where: \.isAdmin) ?? false
  }

  var adminOrg: ApiMyOrg? { adminOrgs?.first { $0.orgId == adminOrgID } }

  /// The org an admin screen should load, fetching the list first if this
  /// is the first admin screen to ask.
  func currentAdminOrgID() async -> String? {
    if adminOrgs == nil { await loadOrgs() }
    return adminOrgID
  }

  /// Every tab badge in one request (the web navbar's dots). Quiet on
  /// failure: a badge is a hint, and each tab shows its own errors.
  func refreshBadges() async {
    guard session != nil, let badges = try? await api.notifications(orgId: adminOrgID) else { return }
    // Only what changed: this runs as a tab swipe lands, and setting a value,
    // even to itself, re-runs every view that reads it.
    if swapBadge != badges.swapCount { swapBadge = badges.swapCount }
    if availabilityBadge != badges.availabilityOwed { availabilityBadge = badges.availabilityOwed }
    if adminOrgID != nil, pendingApprovals != badges.approvalCount { pendingApprovals = badges.approvalCount }
    if approvalsByOrg != badges.approvalsByOrg { approvalsByOrg = badges.approvalsByOrg }
    // Even when nothing changed: a push may have left the icon on another number.
    PushCenter.shared.setIconBadge(appBadge)
  }

  /// Refreshes the org list after something changed it, and the Admin tab's
  /// badge with it.
  func refreshAdminOrgs() async {
    guard await fetchOrgs(), let orgId = adminOrgID else { return }
    pendingApprovals = (try? await api.approvals(orgId: orgId).count) ?? pendingApprovals
  }

  /// The org list at launch. The tab strip and the first admin page both ask
  /// for it in the same moment: they share one request. (The badges come from
  /// `refreshBadges`, and the Approvals page counts its own.)
  func loadOrgs() async {
    if let orgsLoad { return await orgsLoad.value }
    let load = Task { _ = await fetchOrgs() }
    orgsLoad = load
    await load.value
    if orgsLoad == load { orgsLoad = nil }
  }
  @ObservationIgnored private var orgsLoad: Task<Void, Never>?

  /// Fetches the org list (and with it the org's look). A failure keeps what
  /// we had: the admin tabs show their own errors when their own loads fail.
  private func fetchOrgs() async -> Bool {
    do {
      let me = try await api.me()
      // Signed out meanwhile: this answer is the last person's.
      guard !Task.isCancelled else { return false }
      if myOrgs != me.memberships { myOrgs = me.memberships }
      applyBranding()
      let orgs = me.adminOrgs
      if adminOrgs != orgs { adminOrgs = orgs }
      if !orgs.contains(where: { $0.orgId == adminOrgID }) { adminOrgID = orgs.first?.orgId }
      return true
    } catch {
      _ = handle(error)
      return false
    }
  }

  // MARK: Org look (AppIcons.swift)

  /// Every org I'm in, from GET /api/me, with each one's look.
  private(set) var myOrgs: [ApiMyOrg] = []
  /// The accent in force; views rebuild when it changes (see MainTabView).
  private(set) var brandColor: UInt32 = Brand.color
  /// The accent, for `.tint`. Reads `brandColor` so the window re-tints.
  var accent: Color { _ = brandColor; return .twAccent }
  /// Which org's look I wear, when I'm in several (Account → Customize).
  private var brandOrgID: String? = UserDefaults.standard.string(forKey: "brand.org")
  var brandOrg: ApiMyOrg? { Branding.brandingOrg(myOrgs, preferred: brandOrgID) }

  /// The icon on the home screen: always the org's. It's chosen only on the
  /// web (Org settings → Customize); the app no longer lets anyone pick one.
  var iconShown: String { Branding.iconToShow(personal: nil, org: brandOrg?.appIcon) }

  func chooseBrandOrg(_ orgId: String) {
    brandOrgID = orgId
    UserDefaults.standard.set(orgId, forKey: "brand.org")
    applyBranding()
  }

  /// Wear the chosen org's colour and icon. Each only changes when it differs,
  /// so a reload doesn't rebuild the screens or re-trigger the icon alert.
  private func applyBranding() {
    let org = brandOrg
    let color = Branding.parseHex(org?.brandColor) ?? Branding.defaultColor
    if color != brandColor {
      Brand.apply(color: color)
      brandColor = color
    }
    // A pick saved by an earlier build no longer counts; drop it.
    if let id = session?.user.id { UserDefaults.standard.removeObject(forKey: "icon.personal.\(id)") }
    Brand.applyIcon(iconShown)
    Brand.rememberSplash(Branding.splashLook(org: org, icon: iconShown))
  }

  /// Calendar and My Schedule's All / one-org switch (OrgMenu). nil =
  /// All, the default. Remembered on this device; signing out forgets it.
  private var viewOrgStored: String? = UserDefaults.standard.string(forKey: "view.org")
  var viewOrgID: String? { OrgFilter.resolved(viewOrgStored, orgIds: myOrgs.map(\.orgId)) }
  func chooseViewOrg(_ orgId: String?) {
    viewOrgStored = orgId
    UserDefaults.standard.set(orgId, forKey: "view.org")
  }
  /// Under All with several orgs, an item's org name (rows say which org).
  func orgNameUnderAll(_ orgId: String?) -> String? {
    guard viewOrgID == nil, myOrgs.count > 1, let orgId else { return nil }
    return myOrgs.first { $0.orgId == orgId }?.orgName
  }

  /// The org's own name for the app ("Rotaly" when it set none).
  var appName: String { Branding.splashLook(org: brandOrg, icon: iconShown).appName }

  /// Every screen routes its errors through here. Returns the words to show,
  /// or nil when the error was a sign-out (the screen is about to go away).
  func handle(_ error: Error) -> String? {
    // A cancelled load says nothing; whatever replaced it reports for itself.
    if error is CancellationError { return nil }
    let apiError = (error as? APIError) ?? .network(error.localizedDescription)
    if apiError == .unauthorized {
      signOut()
      return nil
    }
    return apiError.message
  }
}
