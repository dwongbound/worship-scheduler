import SwiftUI
import TapWorshipKit

// The web's set card pieces: a date tile, teal role chips, a team pill.

/// The soft accent tile a set row leads with (date, weekday or time). It grows
/// with Dynamic Type so its text never truncates to "M…", but stops growing at
/// accessibility2: past that the tile would eat the row and squeeze the name
/// beside it. The tile's facts are read in the row's own label anyway.
struct AccentTile<Content: View>: View {
  let width: CGFloat
  let height: CGFloat
  @ViewBuilder let content: Content
  @ScaledMetric private var scale: CGFloat

  init(width: CGFloat, height: CGFloat, relativeTo style: Font.TextStyle, @ViewBuilder content: () -> Content) {
    self.width = width
    self.height = height
    self.content = content()
    _scale = ScaledMetric(wrappedValue: 1, relativeTo: style)
  }

  var body: some View {
    content
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .padding(.horizontal, 4)
      .frame(width: width * scale, height: height * scale)
      .background(Color.twAccentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .accessibilityHidden(true)
  }
}

extension View {
  /// The cap every AccentTile (and its text) stops growing at.
  func tileTypeCap() -> some View { dynamicTypeSize(...DynamicTypeSize.accessibility2) }
}

/// "NOV / 22" in a soft teal tile, leading a set's card.
struct DateTile: View {
  let date: Date

  private func part(_ style: Date.FormatStyle) -> String {
    var s = style
    s.timeZone = AppConfig.appTimeZone
    return date.formatted(s)
  }

  var body: some View {
    AccentTile(width: 52, height: 60, relativeTo: .title2) {
      VStack(spacing: 0) {
        Text(part(.dateTime.month(.abbreviated)).uppercased())
          .font(TW.caption2.weight(.bold))
          .foregroundStyle(Color.twAccent)
        Text(part(.dateTime.day()))
          .font(TW.title2.weight(.bold))
          .monospacedDigit()
        Text(part(.dateTime.weekday(.abbreviated)))
          .font(TW.caption2)
          .foregroundStyle(.secondary)
      }
    }
    .tileTypeCap()
  }
}

/// A person's initials in a soft accent circle. Grows with the text up to
/// half again its size, and the letters shrink to fit rather than turning
/// into "…" or spilling out of the circle.
struct InitialsAvatar: View {
  let name: String
  var dimmed = false
  var size: CGFloat = 30
  var font: Font = TW.caption.weight(.semibold)
  @ScaledMetric(relativeTo: .caption) private var scale: CGFloat = 1

  var body: some View {
    let side = min(size * scale, size * 1.5)
    Text(TeamList.initials(name))
      .font(font)
      .lineLimit(1)
      .minimumScaleFactor(0.5)
      .padding(3)
      .foregroundStyle(dimmed ? Color.secondary : Color.twAccent)
      .frame(width: side, height: side)
      .background(Circle().fill(dimmed ? Color.secondary.opacity(0.15) : Color.twAccentSoft))
      .accessibilityHidden(true)
  }
}

/// A role I play, as the web's teal pill (indigo-50 / indigo-700 there).
struct RoleChip: View {
  let text: String

  var body: some View {
    Text(text)
      .font(TW.caption.weight(.semibold))
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .foregroundStyle(Color.twAccent)
      .background(Color.twAccentSoft, in: Capsule())
  }
}

/// The set's team, as a small outlined pill.
struct TeamPill: View {
  let text: String

  var body: some View {
    Text(text)
      .font(TW.caption.weight(.medium))
      // A capsule tag is one line: wrapped, it became a lozenge of 2–3 lines.
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .foregroundStyle(.secondary)
      .overlay(Capsule().strokeBorder(Color.twBorder))
  }
}

/// One of my seats as a single pill: the role, tinted and iconed by its
/// status (orange clock = waiting on me, green check = confirmed…). It
/// replaces a role chip and a status pill side by side, which wrapped into a
/// row where it was hard to tell which status went with which role.
struct SeatChip: View {
  let role: String
  let status: AssignmentStatus

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: StatusPill.icon(status))
        .font(TW.caption2.weight(.bold))
      Text(role)
    }
    .font(TW.caption.weight(.semibold))
    .padding(.horizontal, 8)
    .padding(.vertical, 3)
    .foregroundStyle(Color.pillText(StatusPill.tint(status)))
    .background(StatusPill.tint(status).opacity(0.15), in: Capsule())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(role), \(MySets.statusLabel(status))")
  }
}

/// The top of a set's page: the date tile, the full date, then the time and
/// whatever else places it (team, org) on one quiet line. Replaces a stack of
/// Date / Time / Team / Org label rows that read like a form.
struct SetHeaderRow<Trailing: View>: View {
  let start: Date
  let end: Date
  var details: [String?] = []
  @ViewBuilder var trailing: Trailing

  var body: some View {
    HStack(spacing: 12) {
      DateTile(date: start)
      VStack(alignment: .leading, spacing: 4) {
        Text(start.formatted(.dateTime.weekday(.wide).month(.wide).day()))
          .font(TW.headline)
        Text((["\(start.formatted(date: .omitted, time: .shortened)) – \(end.formatted(date: .omitted, time: .shortened))"] + details.compactMap { $0 }).joined(separator: " · "))
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
        trailing
      }
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
  }
}

extension SetHeaderRow where Trailing == EmptyView {
  init(start: Date, end: Date, details: [String?] = []) {
    self.init(start: start, end: end, details: details) { EmptyView() }
  }
}
