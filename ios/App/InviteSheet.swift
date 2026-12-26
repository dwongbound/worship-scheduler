import CoreImage.CIFilterBuiltins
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
  @State private var justCopied = false
  @State private var confirmRotate = false
  @State private var rotating = false

  var body: some View {
    NavigationStack {
      List {
        Section {
          VStack(spacing: 8) {
            // The key itself is the copy button (Dylan 2026-12-22): tap it,
            // feel it, and the line under it says it worked.
            Button(action: copy) {
              VStack(spacing: 4) {
                Text(org?.joinKey ?? "••••••••")
                  .font(.system(.title2, design: .monospaced).weight(.semibold))
                  .foregroundStyle(.primary)
                  .redacted(reason: org == nil ? .placeholder : [])
                  // A new key rolls in over the old one, so "New key"
                  // visibly did something.
                  .contentTransition(.numericText())
                // Inline with the words, so the symbol is the text's size.
                Text(justCopied ? "\(Image(systemName: "checkmark")) Copied" : "Tap to copy")
                  .font(TW.footnote.weight(.medium))
                  .foregroundStyle(justCopied ? Color.green : Color.twAccent)
              }
              .padding(.horizontal, 20)
              .padding(.vertical, 10)
              .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.twFill))
            }
            .buttonStyle(PressScale())
            .disabled(org == nil)
            .accessibilityLabel(org.map { "Join key \($0.joinKey)" } ?? "Join key")
            .accessibilityHint("Copies the key")
            Text("Anyone with this key can join \(org?.name ?? "your org").")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
            if let org, let qr = QRCode.image(JoinKey.link(key: org.joinKey, site: AppConfig.productionURL).absoluteString) {
              // Black on white with its quiet zone, in dark mode too: cameras
              // read that best.
              Image(uiImage: qr)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .frame(width: 170, height: 170)
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(.white))
                .padding(.top, 8)
                .accessibilityLabel("QR code that opens the join page with this key filled in")
              Text("Scan with a phone camera to join.")
                .font(TW.footnote)
                .foregroundStyle(.secondary)
            }
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 12)
        }
        if let org {
          Section {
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
      .sheetChrome(close: { dismiss() })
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

  private func copy() {
    guard let org else { return }
    UIPasteboard.general.string = org.joinKey
    copied += 1
    withAnimation(.snappy) { justCopied = true }
    let mark = copied
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(1.5))
      if copied == mark { withAnimation(.snappy) { justCopied = false } }
    }
  }

  private func load() async {
    guard let orgId = model.adminOrgID else { return }
    do {
      let fresh = try await model.api.orgKey(orgId: orgId)
      // The QR code and the Share / New key rows fade in with the key,
      // rather than popping in under it.
      withAnimation(Motion.reveal) { org = fresh }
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
        let fresh = try await model.api.rotateJoinKey(orgId: orgId)
        withAnimation(.smooth) { org = fresh }
        copied += 1
      } catch {
        self.error = model.handle(error)
      }
      rotating = false
    }
  }
}

/// A brief press-down on a big tappable thing.
private struct PressScale: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? 0.96 : 1)
      .animation(.snappy(duration: 0.15), value: configuration.isPressed)
  }
}

/// A crisp QR code for a string (CoreImage), or nil if it can't be made.
enum QRCode {
  static func image(_ text: String) -> UIImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "M"
    guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
          let cg = CIContext().createCGImage(output, from: output.extent)
    else { return nil }
    return UIImage(cgImage: cg)
  }
}
