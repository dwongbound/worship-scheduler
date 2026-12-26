import SwiftUI
import TapWorshipKit

/// Who's signed in (opening Profile), joining another org, the app's look,
/// and the way out.
struct AccountView: View {
  @Environment(AppModel.self) private var model
  @State private var confirmSignOut = false
  @State private var deleting = false
  @State private var touring = false
  @State private var joining = false
  @AppStorage(AppTheme.storageKey) private var theme = AppTheme.system
  @State private var joinedName: String?

  var body: some View {
    NavigationStack {
      List { Group {
        // Who I am, as one row that opens my profile: the name and email
        // used to sit in a card of their own above a separate Profile row.
        Section {
          NavigationLink {
            ProfileView()
              .pausesTabSwipe()
          } label: {
            HStack(spacing: 12) {
              let name = model.session?.user.name ?? "Profile"
              Text(name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined())
                .font(TW.headline)
                .foregroundStyle(Color.twAccent)
                .frame(width: 44, height: 44)
                .background(Circle().fill(Color.twAccentSoft))
                .accessibilityHidden(true)
              VStack(alignment: .leading, spacing: 2) {
                Text(name).font(TW.headline)
                if let email = model.session?.user.email {
                  Text(email).font(TW.subheadline).foregroundStyle(.secondary)
                }
              }
            }
            .padding(.vertical, 4)
          }
        }
        if model.readOnly {
          Section {
            LabeledContent("Mode", value: "Read-only preview")
          } footer: {
            Text("Make changes on tapworship.com for now.")
          }
        }
        if !model.readOnly {
        Section {
          Button {
            joining = true
          } label: {
            Label("Join another org", systemImage: "person.badge.key")
          }
        } footer: {
          if let joinedName {
            Text("You've joined \(joinedName).")
          } else {
            EmptyView()
          }
        }
        }
        if AppConfig.isDevServer {
          Section {
            LabeledContent("Server", value: AppConfig.baseURL.absoluteString)
          } footer: {
            Text("Development build.")
          }
        }
        Section {
          NavigationLink {
            PushSettingsView().pausesTabSwipe()
          } label: {
            Label("Notifications", systemImage: "bell")
          }
          NavigationLink {
            ProfileView(preferences: true).pausesTabSwipe()
          } label: {
            Label("Preferences", systemImage: "slider.horizontal.3")
          }
          // The optional tour (GuidedTourView): only ever opened from here.
          Button {
            withoutSystemSlide { touring = true }
          } label: {
            Label("Take a tour", systemImage: "sparkles")
              .foregroundStyle(Color.primary)
          }
        }

        // Apple asks for the privacy policy inside the app (guideline 5.1.1).
        Section {
          LegalLink(title: "Privacy", icon: "hand.raised", path: "privacy")
          LegalLink(title: "Terms", icon: "doc.text", path: "terms")
        }

        // Plain List rows: a List row is already at least 44pt, so an extra
        // minHeight frame here only made these two rows taller than the rest.
        Section {
          Button("Sign out", role: .destructive) { confirmSignOut = true }
            // On the button, so the dialog points at it rather than the list.
            .confirmationDialog("Sign out of \(model.appName)?", isPresented: $confirmSignOut, titleVisibility: .visible) {
              Button("Sign out", role: .destructive) { model.signOut() }
            }
        }
        if !model.readOnly {
          Section {
            Button("Delete account", role: .destructive) { deleting = true }
          } footer: {
            Text("This can't be undone.")
          }
        }
      }
.listRowBackground(Color.twCard)
}
      .listStyle(.insetGrouped)
      .twList()
      .pageHeader("Settings") { EmptyView() }
      .guidedTour(isPresented: $touring, isAdmin: model.isAdminAnywhere)
      .sheet(isPresented: $deleting) { Group {
        DeleteAccountView()
      }.backdropFocus() }
      .sheet(isPresented: $joining) { Group {
        JoinAnotherOrgSheet { joinedName = $0 }
      }.backdropFocus() }
    }
  }
}

/// A Settings row that opens one of the website's public legal pages.
private struct LegalLink: View {
  let title: String
  let icon: String
  /// The page on the website, e.g. "privacy".
  let path: String

  var body: some View {
    Link(destination: AppConfig.baseURL.appending(path: path)) {
      Label(title, systemImage: icon).foregroundStyle(Color.primary)
    }
  }
}

/// Account → Join another org: the web's /orgs "Add an org…" for someone
/// who's already in one.
struct JoinAnotherOrgSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let joined: (String) -> Void

  @State private var key = ""
  @State private var working = false
  @State private var errorMessage: String?
  @State private var errorTick = 0
  @State private var mode = JoinMode.enter
  @State private var scanned = 0
  @FocusState private var focused: Bool

  private var trimmed: String { key.trimmingCharacters(in: .whitespaces) }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          PillSegments(JoinMode.allCases, selection: $mode) { $0.rawValue }
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets())
        }
        if mode == .scan {
          Section {
            JoinKeyScanner { found in
              key = found
              scanned += 1
              mode = .enter
              Task { await join() }
            }
            .listRowInsets(EdgeInsets())
          }
        } else {
        Section {
          TextField("Organization key", text: $key)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.join)
            .focused($focused)
            .onSubmit { Task { await join() } }
        } footer: {
          if let errorMessage {
            Label(errorMessage, systemImage: "exclamationmark.circle")
              .foregroundStyle(.red)
          } else {
            Text("Ask that team's admin for their organization's key.")
          }
        }
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Join another org")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(closeDisabled: working, close: { dismiss() }, action: "Join", busy: working, actionDisabled: trimmed.isEmpty) { Task { await join() } }
      .sensoryFeedback(.error, trigger: errorTick)
      .sensoryFeedback(.success, trigger: scanned)
      .onAppear { focused = true }
    }
    .presentationDetents(mode == .scan ? [.large] : [.medium, .large])
  }

  private func join() async {
    guard !trimmed.isEmpty, !working else { return }
    working = true
    errorMessage = nil
    do {
      let org = try await model.joinOrg(key: trimmed)
      await model.refreshAdminOrgs()
      joined(org.name)
      dismiss()
    } catch {
      if let message = model.handle(error) {
        errorMessage = message
        errorTick += 1
      }
    }
    working = false
  }
}

#Preview("Account") {
  AccountView()
    .environment(AppModel.preview(signedIn: true))
}

/// The one way to delete an account in the app, and deliberately hard to do
/// by accident: it says plainly that it can't be undone, lists what goes, and
/// the button stays off until DELETE is typed. The server checks the same
/// phrase (lib/accountDeletion.ts), and refuses while you're an org's only admin.
struct DeleteAccountView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var typed = ""
  @State private var working = false
  @State private var errorMessage: String?
  @State private var errorTick = 0
  @FocusState private var focused: Bool

  private var armed: Bool { AccountDeletion.matches(typed) && !working }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          VStack(alignment: .leading, spacing: 10) {
            Label {
              Text("This can't be undone.")
                .font(TW.title3.bold())
            } icon: {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
            }
            Text("No one can restore it, admins included.")
              .font(TW.subheadline)
          }
          .padding(.vertical, 4)
        }

        Section("Deleting your account removes, for good") {
          bullet("person.crop.circle.badge.xmark", "Your sign-in and profile")
          bullet("person.3", "Your place in every org and team")
          bullet("music.note.list", "Every set you're on, upcoming and past. Your seats on upcoming sets open up.")
          bullet("calendar.badge.minus", "Your availability, cover requests and swaps")
          bullet("calendar", "Any Google Calendar you connected for an org, which gets disconnected")
        }

        Section {
          TextField("Type \(AccountDeletion.phrase) to confirm", text: $typed)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .focused($focused)
            .disabled(working)
        } header: {
          Text("Type \(AccountDeletion.phrase) to confirm")
        } footer: {
          if let errorMessage {
            Label(errorMessage, systemImage: "exclamationmark.circle")
              .foregroundStyle(.red)
              .transition(.opacity)
          }
        }

        Section {
          Button(role: .destructive, action: deleteAccount) {
            ZStack {
              Text("Delete My Account Forever").opacity(working ? 0 : 1)
              if working { ProgressView().tint(.white).accessibilityLabel("Deleting your account") }
            }
          }
          .buttonStyle(ActionButtonStyle(kind: .destructive))
          .listRowInsets(EdgeInsets())
          .listRowBackground(Color.clear)
          .disabled(!armed)
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Delete account")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(closeDisabled: working, close: { dismiss() })
      .animation(.default, value: errorMessage)
      .sensoryFeedback(.error, trigger: errorTick)
      .interactiveDismissDisabled(working)
    }
  }

  private func bullet(_ symbol: String, _ text: String) -> some View {
    Label(text, systemImage: symbol)
      .font(TW.subheadline)
  }

  private func deleteAccount() {
    guard armed else { return }
    working = true
    errorMessage = nil
    focused = false
    Task {
      do {
        // On success the session ends and the whole app goes back to sign-in,
        // taking this sheet with it.
        try await model.deleteAccount(confirm: typed.trimmingCharacters(in: .whitespaces))
      } catch {
        working = false
        if let message = model.handle(error) {
          errorMessage = message
          errorTick += 1
        }
      }
    }
  }
}

#Preview("Delete account") {
  DeleteAccountView()
    .environment(AppModel.preview(signedIn: true))
}

#Preview("Delete account · dark, largest text") {
  DeleteAccountView()
    .environment(AppModel.preview(signedIn: true))
    .preferredColorScheme(.dark)
    .dynamicTypeSize(.accessibility5)
}
