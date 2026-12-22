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
          if let current { OrgIcon(key: current.appIcon, scale: 0.82) } else {
            Image(systemName: "square.stack").font(TW.caption.weight(.semibold)).frame(width: 18, height: 18)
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
            // Approvals waiting in that org, so ones elsewhere can be found.
            let waiting = model.approvalsByOrg?[org.orgId] ?? 0
            Label {
              Text(waiting > 0 ? "\(org.orgName) (\(waiting))" : org.orgName)
            } icon: { OrgIcon(key: org.appIcon) }
              .tag(Optional(org.orgId))
              .accessibilityLabel(waiting > 0 ? "\(org.orgName), \(waiting) waiting" : org.orgName)
          }
        }
      } label: {
        HeaderMenuLabel(title: current?.orgName ?? "Org") { OrgIcon(key: current?.appIcon, scale: 0.82) }
      }
      .sensoryFeedback(.selection, trigger: model.adminOrgID)
      .accessibilityLabel("Org: \(current?.orgName ?? "")")
      .accessibilityHint("Switches org")
    }
  }
}

/// A header menu's button, ONE look wherever it sits (Dylan 2026-12-21:
/// compact, the same on Calendar, My Schedule and Admin): small icon, the
/// selection's name, a chevron, in a soft 34pt capsule. Callers in a nav
/// bar hide the bar's own glass so it isn't drawn bigger there.
struct HeaderMenuLabel<Icon: View>: View {
  let title: String
  @ViewBuilder let icon: () -> Icon

  var body: some View {
    HStack(spacing: 5) {
      icon()
      Text(title)
        .font(TW.footnote.weight(.semibold))
        .lineLimit(1)
        .truncationMode(.tail)
        .frame(maxWidth: 110, alignment: .leading)
      Image(systemName: "chevron.down")
        .font(.system(size: 10, weight: .bold))
        .foregroundStyle(.secondary)
    }
    // Hug the name (up to 110pt, then truncate) rather than stretching
    // across whatever room the header row offers.
    .fixedSize()
    .foregroundStyle(Color.primary)
    .padding(.leading, 6)
    .padding(.trailing, 10)
    .frame(height: 34)
    .background(Capsule().fill(Color.twFill))
    .contentShape(Capsule())
  }
}

/// The org menu as a nav-bar item, without the bar's glass around it.
struct OrgMenuToolbarItem: ToolbarContent {
  var body: some ToolbarContent {
    if #available(iOS 26.0, *) {
      ToolbarItem(placement: .topBarTrailing) { OrgMenu() }
        .sharedBackgroundVisibility(.hidden)
    } else {
      ToolbarItem(placement: .topBarTrailing) { OrgMenu() }
    }
  }
}

/// An org's built-in icon, small.
struct OrgIcon: View {
  let key: String?
  var scale: CGFloat = 1
  var body: some View {
    Image("IconPreview-\(key ?? Branding.defaultIcon)")
      .resizable()
      .frame(width: 22 * scale, height: 22 * scale)
      .clipShape(RoundedRectangle(cornerRadius: 5 * scale, style: .continuous))
      .accessibilityHidden(true)
  }
}
