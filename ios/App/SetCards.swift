import SwiftUI
import TapWorshipKit

// The web's set card pieces: a date tile, teal role chips, a team pill.

/// "NOV / 22" in a soft teal tile, leading a set's card.
struct DateTile: View {
  let date: Date
  // Grows with the text inside it (2026-12-25): a fixed 52×60 clipped the
  // day number at the larger Dynamic Type sizes. Same size at the default.
  @ScaledMetric(relativeTo: .title2) private var width: CGFloat = 52
  @ScaledMetric(relativeTo: .title2) private var height: CGFloat = 60

  private func part(_ style: Date.FormatStyle) -> String {
    var s = style
    s.timeZone = AppConfig.appTimeZone
    return date.formatted(s)
  }

  var body: some View {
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
    .frame(width: width, height: height)
    .background(Color.twAccentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
    .foregroundStyle(StatusPill.tint(status))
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
