import SwiftUI

/// The app's one segmented control (Dylan 2026-12-22): a pill sliding in a
/// track. Every segment keeps 12pt either side of its label and the pill
/// keeps 4pt from the track all round, so a selected label (with a badge,
/// say) never touches its pill's edge. Segments are as wide as their labels
/// with the spare width shared out, rather than equal quarters that clip the
/// long one.
struct PillSegments<Value: Hashable, Label: View>: View {
  let values: [Value]
  @Binding var selection: Value
  /// Small enough to ride in a header (Week | Month): sized to its labels.
  var compact = false
  @ViewBuilder let label: (Value, Bool) -> Label

  @Namespace private var pill

  var body: some View {
    ContentWidthRow {
      ForEach(values, id: \.self) { value in
        let on = value == selection
        Button {
          withAnimation(.smooth(duration: 0.3)) { selection = value }
        } label: {
          label(value, on)
            .font((compact ? TW.footnote : TW.subheadline).weight(on ? .semibold : .regular))
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .foregroundStyle(.primary)
            .padding(.horizontal, compact ? 10 : 12)
            .frame(maxWidth: .infinity, minHeight: compact ? 28 : 36)
            .background {
              if on {
                Capsule().fill(Color.twCard)
                  .shadow(color: .black.opacity(0.08), radius: 2, y: 1)
                  .matchedGeometryEffect(id: "pill", in: pill)
              }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
      }
    }
    .padding(4)
    .background(Capsule().fill(Color.twFill))
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .sensoryFeedback(.selection, trigger: selection)
  }
}

extension PillSegments where Label == Text {
  /// Plain text segments.
  init(_ values: [Value], selection: Binding<Value>, compact: Bool = false, title: @escaping (Value) -> String) {
    self.init(values: values, selection: selection, compact: compact) { value, _ in Text(title(value)) }
  }
}

/// Each child at its own width plus an equal share of what's left; when the
/// labels don't fit, all shrink in proportion (their text scales down).
private struct ContentWidthRow: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let ideals = subviews.map { $0.sizeThatFits(.unspecified) }
    let width = proposal.width ?? ideals.reduce(0) { $0 + $1.width }
    return CGSize(width: width, height: ideals.map(\.height).max() ?? 0)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let ideals = subviews.map { $0.sizeThatFits(.unspecified).width }
    let total = max(ideals.reduce(0, +), 1)
    let spare = (bounds.width - total) / CGFloat(max(subviews.count, 1))
    var x = bounds.minX
    for (i, subview) in subviews.enumerated() {
      let width = spare >= 0 ? ideals[i] + spare : ideals[i] * bounds.width / total
      subview.place(at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(width: width, height: bounds.height))
      x += width
    }
  }
}
