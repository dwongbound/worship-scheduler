import SwiftUI
import TapWorshipKit

/// Account › Org notifications (admins): which of the bot's Slack DMs an org
/// sends at all. Each switch saves as it's flipped and springs back if the
/// server refuses, like Profile. Mirrors Org settings › Notifications.
struct OrgNotificationsView: View {
  @Environment(AppModel.self) private var model
  /// Opened for one org (Admin's gear): no picker, that org only.
  var fixedOrgId: String? = nil
  @State private var orgId: String?
  @State private var prefs: [String: Bool]?
  @State private var error: String?

  private var orgs: [ApiMyOrg] { model.myOrgs.filter(\.isAdmin) }

  var body: some View {
    List {
      if orgs.count > 1 && fixedOrgId == nil {
        Section {
          Picker("Organization", selection: $orgId) {
            ForEach(orgs) { Text($0.orgName).tag(Optional($0.orgId)) }
          }
        }
      }
      Section {
        ForEach(OrgNotifications.kinds, id: \.key) { kind in
          Toggle(kind.label, isOn: Binding(
            get: { OrgNotifications.isOn(kind.key, in: prefs) },
            set: { on in set(kind.key, on) }
          ))
          .disabled(prefs == nil || model.readOnly)
        }
      } header: {
        Text("Slack messages")
      } footer: {
        Text(error ?? "Off stops that message for everyone in the org. Channel posts aren't affected.")
          .foregroundStyle(error == nil ? Color.secondary : Color.red)
      }
    }
    .listRowBackground(Color.twCard)
    // Admin amber: these are the org's settings, reached from Admin.
    .tint(Color.twAdmin)
    .twList()
    .navigationTitle("Org notifications")
    .navigationBarTitleDisplayMode(.inline)
    .task(id: orgId) {
      if orgId == nil { orgId = fixedOrgId ?? model.adminOrgID ?? orgs.first?.orgId; return }
      await load()
    }
  }

  private func load() async {
    guard let orgId else { return }
    prefs = nil
    error = nil
    do {
      let fresh = try await model.api.orgNotifications(orgId: orgId).notificationPrefs ?? [:]
      // The switches slide to their saved positions instead of jumping.
      withAnimation(.smooth) { prefs = fresh }
    } catch {
      self.error = model.handle(error)
    }
  }

  private func set(_ key: String, _ on: Bool) {
    guard let orgId else { return }
    let before = prefs
    prefs?[key] = on
    error = nil
    Task {
      do {
        try await model.api.setOrgNotification(orgId: orgId, key: key, on: on)
      } catch {
        // Slides back, so it's clear the change didn't stick.
        withAnimation(.smooth) { prefs = before }
        self.error = model.handle(error)
      }
    }
  }
}
