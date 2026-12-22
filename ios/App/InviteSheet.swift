import SwiftUI
import TapWorshipKit

/// Admin › Team › +: the org's join key, to copy or share, and a way to
/// replace it when it's been passed around too far (Org settings › General
/// on the web). People join with it from Account › Join another org.
struct InviteSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  @State private var org: ApiOrgKey?
  @State private var error: String?
  @State private var copied = 0
  @State private var confirmRotate = false
  @State private var rotating = false

  var body: some View {
    NavigationStack {
      List {
        Section {
          VStack(spacing: 8) {
            Text(org?.joinKey ?? "••••••••")
              .font(.system(.title2, design: .monospaced).weight(.semibold))
              .textSelection(.enabled)
              .redacted(reason: org == nil ? .placeholder : [])
            Text("Anyone with this key can join \(org?.name ?? "your org").")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 12)
        }
        if let org {
          Section {
            Button {
              UIPasteboard.general.string = org.joinKey
              copied += 1
            } label: {
              Label("Copy", systemImage: "doc.on.doc")
            }
            ShareLink(item: JoinKey.invite(orgName: org.name, key: org.joinKey, appName: model.appName, site: AppConfig.productionURL)) {
              Label("Share", systemImage: "square.and.arrow.up")
            }
          }
          Section {
            Button("New key", role: .destructive) { confirmRotate = true }
              .disabled(rotating)
          } footer: {
            Text("The old key stops working. People already in stay in.")
          }
        }
        if let error {
          Section { Text(error).foregroundStyle(.red) }
        }
      }
      .listRowBackground(Color.twCard)
      .twList()
      .navigationTitle("Invite")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button { dismiss() } label: { Image(systemName: "xmark") }
            .accessibilityLabel("Close")
        }
      }
      .confirmationDialog("Replace the join key?", isPresented: $confirmRotate, titleVisibility: .visible) {
        Button("New key", role: .destructive) { rotate() }
      } message: {
        Text("Anyone holding the old key won't be able to use it.")
      }
    }
    .presentationDetents([.medium, .large])
    .presentationBackground(.regularMaterial)
    .sensoryFeedback(.success, trigger: copied)
    .task { await load() }
  }

  private func load() async {
    guard let orgId = model.adminOrgID else { return }
    do {
      org = try await model.api.orgKey(orgId: orgId)
    } catch {
      self.error = model.handle(error)
    }
  }

  private func rotate() {
    guard let orgId = model.adminOrgID else { return }
    rotating = true
    error = nil
    Task {
      do {
        org = try await model.api.rotateJoinKey(orgId: orgId)
        copied += 1
      } catch {
        self.error = model.handle(error)
      }
      rotating = false
    }
  }
}
