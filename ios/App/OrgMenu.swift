import SwiftUI
import TapWorshipKit

/// The org menu at the top right of Calendar and My Schedule (Dylan
/// 2026-12-21): a button naming the org on screen — "All orgs" by default —
/// that opens a menu of All then each org I'm in, the current one ticked.
/// Shared by both tabs. Draws nothing when I'm in only one org.
struct OrgMenu: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    if model.myOrgs.count > 1 {
      let current = model.myOrgs.first { $0.orgId == model.viewOrgID }
      Menu {
        Picker("Organization", selection: Binding(
          get: { model.viewOrgID ?? "" },
          set: { model.chooseViewOrg($0.isEmpty ? nil : $0) }
        )) {
          Label("All orgs", systemImage: "square.stack").tag("")
          ForEach(model.myOrgs) { org in
            Label { Text(org.orgName) } icon: { OrgIcon(key: org.appIcon) }.tag(org.orgId)
          }
        }
      } label: {
        HeaderMenuLabel(title: current?.orgName ?? "All orgs") {
          if let current { OrgIcon(key: current.appIcon) } else {
            Image(systemName: "square.stack").font(TW.subheadline.weight(.semibold))
          }
        }
      }
      .sensoryFeedback(.selection, trigger: model.viewOrgID)
      .accessibilityLabel("Organization: \(current?.orgName ?? "All orgs")")
      .accessibilityHint("Shows one org, or all of them")
    }
  }
}

/// The admin tabs' org menu, same look: one org at a time (admin work is
/// always one org's), only orgs I administer.
struct AdminOrgMenu: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    if let orgs = model.adminOrgs, orgs.count > 1 {
      let current = model.adminOrg
      Menu {
        Picker("Org", selection: Binding(get: { model.adminOrgID }, set: { model.adminOrgID = $0 })) {
          ForEach(orgs) { org in
            Label { Text(org.orgName) } icon: { OrgIcon(key: org.appIcon) }.tag(Optional(org.orgId))
          }
        }
      } label: {
        HeaderMenuLabel(title: current?.orgName ?? "Org", inBar: false) { OrgIcon(key: current?.appIcon) }
      }
      .sensoryFeedback(.selection, trigger: model.adminOrgID)
      .accessibilityLabel("Org: \(current?.orgName ?? "")")
      .accessibilityHint("Switches org")
    }
  }
}

/// A header menu's button: icon, the selection's name, a chevron, in a soft
/// capsule 44pt tall. Long names truncate rather than push the title.
struct HeaderMenuLabel<Icon: View>: View {
  let title: String
  /// In the navigation bar (which brings its own glass on iOS 26), or drawn
  /// in a page's own header (Admin), which always needs the capsule.
  var inBar = true
  @ViewBuilder let icon: () -> Icon

  var body: some View {
    HStack(spacing: 6) {
      icon()
      Text(title)
        .font(TW.subheadline.weight(.semibold))
        .lineLimit(1)
        .truncationMode(.tail)
        .frame(maxWidth: 150, alignment: .leading)
        .fixedSize(horizontal: true, vertical: false)
      Image(systemName: "chevron.down")
        .font(TW.caption.weight(.bold))
        .foregroundStyle(.secondary)
    }
    .foregroundStyle(Color.primary)
    .padding(.horizontal, 12)
    .frame(minHeight: 44)
    .modifier(MenuCapsule(inBar: inBar))
    .contentShape(Capsule())
  }
}

/// iOS 26 already wraps a bar item in glass; a capsule of our own inside it
/// drew two. Before 26, the soft capsule is the button's only edge.
private struct MenuCapsule: ViewModifier {
  let inBar: Bool
  func body(content: Content) -> some View {
    if #available(iOS 26.0, *), inBar {
      content
    } else {
      content.background(Capsule().fill(Color(.tertiarySystemFill)))
    }
  }
}

/// An org's built-in icon, small.
struct OrgIcon: View {
  let key: String?
  var body: some View {
    Image("IconPreview-\(key ?? Branding.defaultIcon)")
      .resizable()
      .frame(width: 22, height: 22)
      .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
      .accessibilityHidden(true)
  }
}
