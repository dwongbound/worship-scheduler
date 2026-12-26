import SwiftUI
import TapWorshipKit

/// A signed-in account that's in no org yet — a new Apple or Google sign-up.
/// The web's /join: enter the key your team's admin gave you.
struct JoinOrgView: View {
  @Environment(AppModel.self) private var model
  @State private var key = ""
  @State private var joining = false
  @State private var errorMessage: String?
  @State private var errorTick = 0
  @State private var mode = JoinMode.enter
  @State private var scanned = 0
  @FocusState private var focused: Bool

  private var canJoin: Bool { !key.trimmingCharacters(in: .whitespaces).isEmpty && !joining && !model.readOnly }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          VStack(alignment: .leading, spacing: 6) {
            Text("Join your team")
              .font(TW.title2.bold())
            Text(model.readOnly
                 ? "This read-only preview can't join an org. Join with your org's key on tapworship.com, then sign in here again."
                 : "Ask your worship team's admin for your organization's key, then enter it here.")
              .font(TW.subheadline)
              .foregroundStyle(.secondary)
          }
          .padding(.vertical, 4)
          .listRowBackground(Color.clear)
        }
        if !model.readOnly {
          Section {
            PillSegments(JoinMode.allCases, selection: $mode) { $0.rawValue }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
          }
        }
        if mode == .scan {
          Section {
            JoinKeyScanner { found in
              key = found
              scanned += 1
              mode = .enter
              join()
            }
            .listRowInsets(EdgeInsets())
          }
        }
        Section {
          TextField("Organization key", text: $key)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.join)
            .focused($focused)
            .onSubmit(join)
        } footer: {
          if let errorMessage {
            Label(errorMessage, systemImage: "exclamationmark.circle")
              .foregroundStyle(.red)
              .transition(.opacity)
          }
        }
        Section {
          Button(action: join) {
            ZStack {
              Text("Join").opacity(joining ? 0 : 1)
              if joining { ProgressView().tint(.white).accessibilityLabel("Joining") }
            }
          }
          .buttonStyle(ActionButtonStyle(kind: .primary))
          .listRowInsets(EdgeInsets())
          .listRowBackground(Color.clear)
          .disabled(!canJoin)
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Welcome")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button("Sign out") { model.signOut() }
        }
      }
      .animation(.default, value: errorMessage)
      .sensoryFeedback(.error, trigger: errorTick)
      .sensoryFeedback(.success, trigger: scanned)
      // Sign up passes through here under the full-screen loader: no
      // keyboard until that has gone.
      .onAppear { focused = !model.signingIn }
      .onChange(of: model.signingIn) { _, signingIn in if !signingIn { focused = true } }
    }
  }

  private func join() {
    guard canJoin else { return }
    joining = true
    errorMessage = nil
    Task {
      defer { joining = false }
      do {
        try await model.joinOrg(key: key.trimmingCharacters(in: .whitespaces))
      } catch {
        if let message = model.handle(error) {
          errorMessage = message
          errorTick += 1
        }
      }
    }
  }
}

#Preview("Join an org") {
  JoinOrgView()
    .environment(AppModel.preview(signedIn: true))
}
