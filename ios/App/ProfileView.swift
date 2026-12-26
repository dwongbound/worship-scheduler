import SwiftUI
import TapWorshipKit

/// The web's /profile, in the app: name and email, password, my teams and
/// roles, Google Calendar invites and the daily summary. Switches save as
/// they're flipped and spring back if the server refuses, like iOS Settings;
/// text fields save with the Save button.
struct ProfileView: View {
  @Environment(AppModel.self) private var model
  /// Settings › Preferences (Dylan 2026-12-22): the same screen showing only
  /// the person's preferences — appearance, calendar invites, the morning
  /// summary, Slack — while Profile keeps name, email, password and teams.
  var preferences = false
  @AppStorage(AppTheme.storageKey) private var theme = AppTheme.system

  @State private var profile: ApiProfile?
  @State private var loadError: String?

  @State private var name = ""
  @State private var email = ""
  @State private var saving = false
  @State private var saveError: String?
  @State private var savedTick = 0

  @State private var changingPassword = false
  @State private var slackEditing: ApiProfile.Membership?
  @State private var slackDraft = ""
  @State private var slackError: String?
  @State private var askWithdraw = false

  private var nameChanged: Bool {
    guard let profile else { return false }
    return ProfileRules.cleanName(name) != profile.name || ProfileRules.cleanEmail(email) != profile.email
  }

  var body: some View {
    Group {
      if let profile {
        form(profile).loadedContent()
      } else if let loadError {
        BrandedEmpty(title: "Couldn't load your profile", systemImage: "wifi.exclamationmark", message: loadError) {
          Button("Try Again") { Task { await load() } }
            .buttonStyle(.borderedProminent)
        }
      } else {
        // The profile's own shape, greyed and shimmering, while it loads.
        Form { Group {
          Section("Name and email") {
            Text("Firstname Lastname")
            Text("someone@example.com")
          }
          Section("My teams") {
            Text("Sunday Team")
            Text("Worship Leader, Vox")
          }
          Section { Text("Morning summary") }
        }
.listRowBackground(Color.twCard)
}.twList()
        .skeleton("Loading your profile")
      }
    }
    .animation(.smooth(duration: 0.35), value: profile == nil)
    .navigationTitle(preferences ? "Preferences" : "Profile")
    .navigationBarTitleDisplayMode(.inline)
    .task { if profile == nil { await load() } }
    .refreshable { await load() }
    .sensoryFeedback(.success, trigger: savedTick)
    .alert("Slack member ID", isPresented: Binding(
      get: { slackEditing != nil },
      set: { if !$0 { slackEditing = nil } }
    ), presenting: slackEditing) { org in
      TextField("U0123ABCDEF", text: $slackDraft)
        .textInputAutocapitalization(.characters)
        .autocorrectionDisabled()
      Button("Save") {
        let typed = slackDraft.trimmingCharacters(in: .whitespaces)
        if typed.isEmpty {
          Task { await saveSlack(org, nil) }
        } else if let id = SlackLink.cleanId(typed) {
          Task { await saveSlack(org, id) }
        } else {
          slackError = "That doesn't look like a Slack member ID (it starts with U)."
        }
      }
      if org.slackUserId != nil {
        Button("Unlink", role: .destructive) { Task { await saveSlack(org, nil) } }
      }
      Button("Close", role: .cancel) {}
    } message: { org in
      Text("Your member ID in \(org.slackTeamName ?? org.orgName)'s Slack.")
    }
  }

  private func saveSlack(_ org: ApiProfile.Membership, _ id: String?) async {
    slackError = nil
    do {
      _ = try await model.api.setSlackId(orgId: org.orgId, id)
      savedTick += 1
      await load()
    } catch {
      slackError = model.handle(error)
    }
  }

  private func form(_ me: ApiProfile) -> some View {
    Form { Group {
      if preferences {
        Section {
          PillSegments(AppTheme.allCases, selection: $theme) { $0.title }
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets())
        } header: {
          Text("Appearance")
        }
        preferenceSections(me)
        HiccupSection()
      } else {
        profileSections(me)
      }
    }
.listRowBackground(Color.twCard)
}.twList()
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        if saving {
          ProgressView()
        } else if nameChanged && !model.readOnly && !preferences {
          Button("Save") { Task { await saveNameAndEmail() } }
            .disabled(ProfileRules.cleanName(name) == nil)
        }
      }
    }
    .confirmationDialog(
      "Also remove the invites you already have?",
      isPresented: $askWithdraw,
      titleVisibility: .visible
    ) {
      Button("Remove them") { Task { await save { $0.calendarInvites = false; $0.withdrawInvites = true } } }
      Button("Keep them", role: .cancel) {}
    } message: {
      Text("New sets won't be added either way.")
    }
    .sheet(isPresented: $changingPassword) { Group {
      ChangePasswordSheet(profile: me)
    }.backdropFocus() }
  }

  @ViewBuilder private func profileSections(_ me: ApiProfile) -> some View {
      Section {
        TextField("Name", text: $name)
          .textContentType(.name)
          .disabled(model.readOnly)
          .submitLabel(.done)
        TextField("Email", text: $email)
          .textContentType(.emailAddress)
          .keyboardType(.emailAddress)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .disabled(!me.hasPassword || model.readOnly)
          .foregroundStyle(me.hasPassword ? .primary : .secondary)
      } header: {
        Text("Name and email")
      } footer: {
        if let saveError {
          Label(saveError, systemImage: "exclamationmark.circle").foregroundStyle(.red)
        } else if model.readOnly {
          Text("Read-only preview: edit your profile on tapworship.com.")
        } else if !me.hasPassword {
          Text("Your email comes from Google or Apple.")
        } else {
          Text("Calendar invites go here.")
        }
      }

      if me.hasPassword && !model.readOnly {
        Section {
          Button("Change password") { changingPassword = true }
        }
      }

      Section {
        if me.teams.isEmpty {
          Text("You're not on a team yet").foregroundStyle(.secondary)
        }
        ForEach(me.teams) { team in
          VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
              Text(team.name).font(TW.headline)
              if me.memberships.count > 1, let org = me.orgName(for: team) {
                Text(org).font(TW.caption).foregroundStyle(.secondary)
              }
              Spacer()
              if !team.active {
                Text("Paused")
                  .font(TW.caption.weight(.semibold))
                  .padding(.horizontal, 8).padding(.vertical, 2)
                  .background(.gray.opacity(0.15), in: Capsule())
                  .foregroundStyle(.secondary)
              }
            }
            Text(team.roleLabels.isEmpty ? "No roles yet" : team.roleLabels.joined(separator: ", "))
              .font(TW.subheadline)
              .foregroundStyle(.secondary)
          }
          .padding(.vertical, 2)
          .accessibilityElement(children: .combine)
        }
      } header: {
        Text("My teams")
      } footer: {
        Text("Set by your org admin.")
      }

  }

  @ViewBuilder private func preferenceSections(_ me: ApiProfile) -> some View {
      if me.email != nil {
        Section {
          Toggle("Put my sets on my calendar", isOn: Binding(
            get: { profile?.calendarInvites ?? true },
            set: { on in Task { await setInvites(on) } }
          ))
          .disabled(model.readOnly)
          if me.calendarInvites {
            Toggle("Email me about changes", isOn: Binding(
              get: { profile?.calendarInviteEmails ?? true },
              set: { on in Task { await save { $0.calendarInviteEmails = on } } }
            ))
            .disabled(model.readOnly)
          }
        } header: {
          Text("Google Calendar")
        } footer: {
          if me.calendarInvites, let address = me.inviteAddress {
            Text("Invites go to \(address).")
          } else {
            Text("You stay on the roster, without invites.")
          }
        }
      }

      Section {
        Toggle("Morning summary", isOn: Binding(
          get: { profile?.dailyDigest ?? true },
          set: { on in Task { await save { $0.dailyDigest = on } } }
        ))
        .disabled(model.readOnly)
      } footer: {
        EmptyView()
      }

      let slackOrgs = SlackLink.orgs(me)
      if !slackOrgs.isEmpty {
        Section {
          ForEach(slackOrgs, id: \.orgId) { org in
            Button {
              slackEditing = org
              slackDraft = org.slackUserId ?? ""
            } label: {
              HStack {
                Text(slackOrgs.count > 1 ? org.orgName : (org.slackTeamName ?? org.orgName))
                  .foregroundStyle(.primary)
                Spacer()
                Text(org.slackUserId == nil ? "Not linked" : "Linked")
                  .foregroundStyle(org.slackUserId == nil ? Color.secondary : Color.green)
              }
            }
            .disabled(model.readOnly)
          }
        } header: {
          Text("Slack")
        } footer: {
          Text(slackError ?? "Links you to the team's DMs and group chats. In Slack: your profile › ⋯ › Copy member ID.")
            .foregroundStyle(slackError == nil ? Color.secondary : Color.red)
        }
      }
  }

  private func load() async {
    loadError = nil
    do {
      let fresh = try await model.api.profile()
      withAnimation(Motion.reveal) { profile = fresh }
      name = fresh.name ?? ""
      email = fresh.email ?? ""
    } catch {
      // Fades in over the skeleton, like a loaded profile does.
      withAnimation(Motion.reveal) { loadError = model.handle(error) }
    }
  }

  /// Saves one change on top of my current name and email, then reloads.
  /// On failure the reload puts the switch back where the server has it.
  private func save(_ change: (inout ProfileUpdate) -> Void) async {
    guard let current = profile else { return }
    var update = ProfileUpdate(keeping: current)
    change(&update)
    saving = true
    saveError = nil
    do {
      try await model.api.updateProfile(update)
      savedTick += 1
    } catch {
      saveError = model.handle(error)
    }
    let typedName = name, typedEmail = email
    await load()
    // A switch save shouldn't throw away an unsaved name or email edit.
    name = typedName
    email = typedEmail
    saving = false
  }

  /// Off saves first, then asks about invites already sent — so a dismissed
  /// question can't leave the switch disagreeing with the server (the web
  /// does the same).
  private func setInvites(_ on: Bool) async {
    await save { $0.calendarInvites = on }
    if !on && saveError == nil { askWithdraw = true }
  }

  private func saveNameAndEmail() async {
    guard let current = profile, let cleanName = ProfileRules.cleanName(name) else { return }
    var update = ProfileUpdate(keeping: current)
    update.name = cleanName
    update.email = current.hasPassword ? ProfileRules.cleanEmail(email) : current.email
    saving = true
    saveError = nil
    do {
      try await model.api.updateProfile(update)
      model.renameSession(to: cleanName)
      savedTick += 1
      await load()
    } catch {
      saveError = model.handle(error)
    }
    saving = false
  }
}

/// New password, twice. The server wants 8+ characters.
struct ChangePasswordSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let profile: ApiProfile

  @State private var password = ""
  @State private var confirm = ""
  @State private var working = false
  @State private var error: String?
  @FocusState private var focused: Bool

  private var problem: String? { ProfileRules.passwordProblem(password, confirm: confirm) }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          SecureField("New password", text: $password)
            .textContentType(.newPassword)
            .focused($focused)
          SecureField("Confirm new password", text: $confirm)
            .textContentType(.newPassword)
        } footer: {
          if let error {
            Label(error, systemImage: "exclamationmark.circle").foregroundStyle(.red)
          } else if !password.isEmpty, !confirm.isEmpty, let problem {
            Text(problem)
          } else {
            Text("At least \(ProfileRules.minPasswordLength) characters.")
          }
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Change password")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(closeDisabled: working, close: { dismiss() }, action: "Save", busy: working, actionDisabled: problem != nil) { Task { await save() } }
      .onAppear { focused = true }
      .interactiveDismissDisabled(working)
    }
    .presentationDetents([.medium])
  }

  private func save() async {
    guard problem == nil else { return }
    var update = ProfileUpdate(keeping: profile)
    update.password = password
    working = true
    error = nil
    do {
      try await model.api.updateProfile(update)
      dismiss()
    } catch {
      self.error = model.handle(error)
    }
    working = false
  }
}
