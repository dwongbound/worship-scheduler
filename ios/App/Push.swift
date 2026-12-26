import SwiftUI
import TapWorshipKit
import UIKit
import UserNotifications

/// iPhone push notifications, the app's half (the server's is lib/push).
///
/// Asks for permission only when the person says so — the one-time sheet
/// after signing in, or Account › Notifications — never at launch. Once
/// allowed, every launch re-registers, which hands the server a fresh token
/// and keeps its lastSeenAt current. Signing out takes the phone off the
/// server's list. A tap on a notification opens the screen it's about.
@MainActor
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
  static let shared = PushCenter()

  /// Set by the app on launch; a weak link so the center never keeps a
  /// signed-out model alive.
  weak var model: AppModel?
  /// This phone's token once Apple has handed it over.
  private(set) var deviceToken: String?

  /// Has the one-time "turn on notifications" sheet been shown on this phone?
  static let askedKey = "push.asked"

  /// Xcode builds get sandbox tokens; TestFlight and the App Store production.
  private static var sandbox: Bool {
    #if DEBUG
    true
    #else
    false
    #endif
  }

  func attach(_ model: AppModel) {
    self.model = model
    UNUserNotificationCenter.current().delegate = self
    #if DEBUG
    // The simulator can't tap a notification for us: launch with
    // TAPWORSHIP_OPEN_PATH=/calendar?set=… to take the same route a tap does.
    if model.session != nil, let path = ProcessInfo.processInfo.environment["TAPWORSHIP_OPEN_PATH"] {
      model.pendingDestination = PushDestination.parse(path)
    }
    #endif
  }

  func status() async -> UNAuthorizationStatus {
    await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
  }

  /// Signed in and already allowed: get a token (Apple calls back below).
  func refresh() async {
    guard model?.session != nil else { return }
    switch await status() {
    case .authorized, .provisional, .ephemeral:
      UIApplication.shared.registerForRemoteNotifications()
    default:
      break
    }
  }

  /// The number on the home-screen icon. Quiet if badges are off.
  func setIconBadge(_ count: Int) {
    UNUserNotificationCenter.current().setBadgeCount(max(count, 0)) { _ in }
  }

  /// Notifications allowed, but the icon's number switched off in iOS Settings.
  func badgesOff() async -> Bool {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    return settings.authorizationStatus == .authorized && settings.badgeSetting == .disabled
  }

  /// The system's question. True if they said yes.
  @discardableResult
  func requestPermission() async -> Bool {
    UserDefaults.standard.set(true, forKey: Self.askedKey)
    let granted = (try? await UNUserNotificationCenter.current()
      .requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    if granted { UIApplication.shared.registerForRemoteNotifications() }
    return granted
  }

  func didRegister(_ data: Data) {
    let token = PushToken.hex(data)
    deviceToken = token
    guard let model, model.session != nil else { return }
    Task {
      // Quietly: a server without the route yet (or offline) just means no
      // notifications for now, never an error on screen.
      try? await model.api.registerPush(
        token: token, sandbox: Self.sandbox, bundleId: Bundle.main.bundleIdentifier ?? "com.tapworship.app"
      )
    }
  }

  /// Signing out: this phone stops getting that person's notifications.
  /// Takes the outgoing session's bearer, since the session is already gone
  /// by the time the request leaves.
  func unregister(bearer: String, baseURL: URL) {
    guard let token = deviceToken else { return }
    let api = APIClient(baseURL: baseURL, token: { bearer })
    Task { try? await api.unregisterPush(token: token) }
  }

  // MARK: UNUserNotificationCenterDelegate

  /// In the app already: still show it as a banner.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    [.banner, .list, .sound]
  }

  /// Tapped: open what it's about.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse
  ) async {
    let path = response.notification.request.content.userInfo["path"] as? String
    await MainActor.run {
      model?.pendingDestination = PushDestination.parse(path) ?? .mySchedule
    }
  }
}

/// UIKit's one way in for remote-notification tokens.
final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    MainActor.assumeIsolated { PushCenter.shared.didRegister(deviceToken) }
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    print("[push] no device token: \(error.localizedDescription)")
  }
}

/// The one-time ask after signing in: what they'd get, then iOS's own prompt.
struct PushPromptSheet: View {
  @Environment(\.dismiss) private var dismiss
  @State private var asking = false

  var body: some View {
    NavigationStack {
      VStack(spacing: 18) {
        Image(systemName: "bell.badge.fill")
          .font(.system(size: 44))
          .foregroundStyle(Color.twAccent)
          .padding(.top, 8)
        Text("Get notified")
          .font(TW.title2.weight(.bold))
        VStack(alignment: .leading, spacing: 12) {
          row("person.badge.plus", "You're added to or taken off a set")
          row("arrow.triangle.2.circlepath", "Someone needs cover, or offers you a swap")
          row("calendar.badge.clock", "Your availability is asked for")
        }
        Text("Change what you get any time in Account › Notifications.")
          .font(TW.footnote)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 24)
      .frame(maxWidth: .infinity)
      .background(Color.twPage)
      .sheetChrome(close: { dismiss() }, action: "Turn On", busy: asking) {
        Task {
          asking = true
          await PushCenter.shared.requestPermission()
          asking = false
          dismiss()
        }
      }
    }
    .presentationDetents([.medium])
    .onAppear { UserDefaults.standard.set(true, forKey: PushCenter.askedKey) }
  }

  private func row(_ icon: String, _ text: String) -> some View {
    Label {
      Text(text)
    } icon: {
      Image(systemName: icon).foregroundStyle(Color.twAccent).frame(width: 28)
    }
  }
}

/// Account › Notifications: my own switches for what reaches this phone.
struct PushSettingsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase
  @State private var status: UNAuthorizationStatus?
  @State private var badgesOff = false
  @State private var prefs: [String: Bool]?
  @State private var error: String?

  private var kinds: [OrgNotifications.Kind] { PushPrefs.kinds(isAdmin: model.isAdminAnywhere) }

  var body: some View {
    List {
      Section {
        switch status {
        case .denied?:
          Button("Open Settings") {
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
          }
        case .notDetermined?:
          Button("Turn On") {
            Task { await PushCenter.shared.requestPermission(); status = await PushCenter.shared.status() }
          }
        default:
          Label("On for this iPhone", systemImage: "checkmark.circle.fill")
            .foregroundStyle(Color.primary)
          if badgesOff {
            Button("Open Settings") {
              if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
          }
        }
      } footer: {
        switch status {
        case .denied?: Text("Notifications are off for Rotaly in iOS Settings.")
        case .notDetermined?: Text("Get a notification when something needs you.")
        default:
          if badgesOff {
            Text("The number on the Rotaly icon is off. Turn on Badges in iOS Settings to see what needs you at a glance.")
          }
        }
      }

      Section {
        ForEach(kinds, id: \.key) { kind in
          Toggle(kind.label, isOn: Binding(
            get: { OrgNotifications.isOn(kind.key, in: prefs) },
            set: { on in set(kind.key, on) }
          ))
          .disabled(prefs == nil || model.readOnly)
        }
      } header: {
        Text("Notify me about")
      } footer: {
        Text(error ?? "Your org's admins can also switch a kind off for everyone.")
          .foregroundStyle(error == nil ? Color.secondary : Color.red)
      }
    }
    .listRowBackground(Color.twCard)
    .tint(Color.twAccent)
    .twList()
    .navigationTitle("Notifications")
    .navigationBarTitleDisplayMode(.inline)
    .task { await load() }
    // Back from iOS Settings: show what they chose there.
    .onChange(of: scenePhase) { _, phase in
      if phase == .active {
        Task {
          let fresh = await PushCenter.shared.status()
          let off = await PushCenter.shared.badgesOff()
          // Back from iOS Settings, the row and its footer change: slide
          // them, don't swap them.
          withAnimation(.smooth) { status = fresh; badgesOff = off }
          await PushCenter.shared.refresh()
        }
      }
    }
  }

  private func load() async {
    status = await PushCenter.shared.status()
    badgesOff = await PushCenter.shared.badgesOff()
    do {
      let fresh = try await model.api.pushPrefs().prefs
      // The switches slide to their saved positions instead of jumping.
      withAnimation(.smooth) { prefs = fresh }
    } catch {
      // A server without push yet: every switch reads on, and stays put.
      if case APIError.server(status: 404, _) = error {
        self.error = "Not on the live site yet."
      } else {
        self.error = model.handle(error)
      }
    }
  }

  private func set(_ key: String, _ on: Bool) {
    let before = prefs
    prefs?[key] = on
    error = nil
    Task {
      do {
        try await model.api.setPushPref(key: key, on: on)
      } catch {
        // Slides back, so it's clear the change didn't stick.
        withAnimation(.smooth) { prefs = before }
        self.error = model.handle(error)
      }
    }
  }
}
