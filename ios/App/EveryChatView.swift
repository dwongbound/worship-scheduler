import SwiftUI
import TapWorshipKit

/// Org settings › In every group chat: the people added to EVERY set's Slack
/// group chat, on top of who's on the set (each person's "Include in all group
/// chats"). Moved here from Admin › Sets (Dylan 2026-12-22: "this should be in
/// the admin settings"); a weekly time's own list still stacks on it there.
/// Chips save at once.
struct EveryChatView: View {
  let orgId: String
  /// Tells org settings the new count, so its row stays right.
  var changed: ([ApiAdminUser]) -> Void = { _ in }

  @Environment(AppModel.self) private var model
  @State private var users: [ApiAdminUser] = []
  @State private var loading = true
  @State private var loadError: String?
  @State private var adding = false
  @State private var error: String?
  @State private var saved = 0

  var body: some View {
    let people = GroupChats.everyChat(users)
    Group {
      if loading && users.isEmpty {
        RotalyLoader(label: "Loading group chats")
      } else if let loadError, users.isEmpty {
        BrandedEmpty(title: "Couldn't load group chats", systemImage: "wifi.exclamationmark", message: loadError) {
          Button("Try Again") { Task { await load() } }
            .buttonStyle(.borderedProminent)
        }
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            Text("Added to every Slack group chat, on top of who's on the set.")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
            FlowLayout(spacing: 6) {
              ForEach(people) { person in
                ChatPersonChip(name: person.name, remove: model.readOnly ? nil : { set(person, on: false) })
              }
              if !model.readOnly { AddChatChip { adding = true } }
            }
            if people.isEmpty && model.readOnly {
              Text("No one yet").font(TW.footnote).foregroundStyle(.secondary)
            }
          }
          .padding(20)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .refreshable { await load() }
      }
    }
    .background(Color.twPage)
    .navigationTitle("In every group chat")
    .navigationBarTitleDisplayMode(.inline)
    .task { await load() }
    .sensoryFeedback(.success, trigger: saved)
    .sheet(isPresented: $adding) {
      AddChatPeopleSheet(people: users, excluded: Set(people.map(\.id))) { person in
        set(person, on: true)
      }
    }
    .alert("Couldn't save that", isPresented: Binding(
      get: { error != nil },
      set: { if !$0 { error = nil } }
    ), actions: {
      Button("OK") { error = nil }
    }, message: { Text(error ?? "") })
  }

  private func set(_ person: ApiAdminUser, on: Bool) {
    guard let index = users.firstIndex(of: person) else { return }
    withAnimation(.smooth) { users[index] = person.with(alwaysInGroupChats: on) }
    changed(users)
    Task {
      do {
        try await model.api.updateMember(person.id, MemberPatch(alwaysInGroupChats: on), orgId: orgId)
        saved += 1
      } catch {
        if case APIError.server(status: 404, _) = error {
          self.error = "Not on the live site yet."
        } else if let message = model.handle(error) {
          self.error = message
        }
        await load()
      }
    }
  }

  private func load() async {
    loading = true
    defer { loading = false }
    do {
      let fresh = try await model.api.adminUsers(orgId: orgId)
      withAnimation(.smooth) { users = fresh }
      loadError = nil
      changed(fresh)
    } catch {
      if let message = model.handle(error) { loadError = message }
    }
  }
}
