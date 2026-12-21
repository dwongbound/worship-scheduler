import SwiftUI
import TapWorshipKit

/// Calendar and My Schedule's org switch, the web's OrgChips: "All" first,
/// then a chip per org I'm in with its icon and name. One tap switches; the
/// row scrolls sideways when it runs out of room. Draws nothing when I'm in
/// only one org. The selected chip wears that org's accent; All the app's.
struct OrgChipsBar: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    if model.myOrgs.count > 1 {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          chip(id: nil, name: "All", icon: nil, color: nil)
          ForEach(model.myOrgs) { org in
            chip(id: org.orgId, name: org.orgName, icon: org.appIcon ?? Branding.defaultIcon, color: org.brandColor)
          }
        }
        .padding(.horizontal, 2)
      }
      .scrollClipDisabled()
      .sensoryFeedback(.selection, trigger: model.viewOrgID)
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Organization")
    }
  }

  private func chip(id: String?, name: String, icon: String?, color: String?) -> some View {
    let on = model.viewOrgID == id
    let fill = color.flatMap { Branding.parseHex($0) }.map { Color(UIColor(hex: $0)) } ?? Color.twAccent
    return Button {
      withAnimation(.smooth(duration: 0.25)) { model.chooseViewOrg(id) }
    } label: {
      HStack(spacing: 6) {
        if let icon {
          Image("IconPreview-\(icon)")
            .resizable()
            .frame(width: 22, height: 22)
            .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        }
        Text(name).font(TW.subheadline.weight(.medium)).lineLimit(1)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 44)
      .foregroundStyle(on ? Color.white : Color.primary)
      .background(Capsule().fill(on ? fill : Color.twCard))
      .overlay(Capsule().strokeBorder(on ? Color.clear : Color.secondary.opacity(0.25)))
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// Under All, a small dot in the set's org accent so sets of different orgs
/// tell apart at a glance. Nothing when one org is picked, or I'm in one.
struct OrgMarker: View {
  @Environment(AppModel.self) private var model
  let orgId: String?

  var body: some View {
    if let color = model.orgAccent(orgId) {
      Circle().fill(color).frame(width: 8, height: 8).padding(.top, 8)
        .accessibilityHidden(true)
    }
  }
}
