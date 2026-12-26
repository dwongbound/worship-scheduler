import SwiftUI

// A tab's main page: its title at the top left of the bar, and its action
// buttons (+ and friends) floating at the bottom right, just above the tab
// bar, where a thumb reaches them.

extension View {
  /// `backdrop`: a frosted band behind the floating row, down to the tab
  /// bar, for a page whose row is a whole bar (Availabilities): list text
  /// no longer shows through the gaps around it.
  func pageHeader<Actions: View>(_ title: String, backdrop: Bool = false, @ViewBuilder actions: @escaping () -> Actions) -> some View {
    modifier(PageHeader(title: title, backdrop: backdrop, actions: actions))
  }

  /// A page with a full-width bar riding just above the tab bar
  /// (Availabilities' form + Submit), and its + on its own above that.
  /// Dylan 2026-12-22: the + and the bar are separate things, and the bar
  /// "moves with the bottom tab bar, so when it shrinks it fills the gap".
  func pageHeader<Bar: View, Actions: View>(
    _ title: String, @ViewBuilder bar: @escaping () -> Bar, @ViewBuilder actions: @escaping () -> Actions
  ) -> some View {
    modifier(PageHeader(title: title, actions: actions, ridesBar: true))
      .modifier(RidesTabBar(bar: bar, actions: actions))
  }
}

/// The bottom stack of a page with a bar: the + floating on its own, the
/// bar full width with a fixed 8pt gap above the tab bar, and a frosted band
/// behind the bar only.
///
/// Both follow the tab bar as it slims: an OFFSET by `tabBarSlide`, in the
/// tab bar's own animation (`TabBarMotion`), started by the same change. Two
/// things it deliberately does not do:
/// - re-lay out. The inset the list gets is the full-size stack, fixed, so
///   the last row always clears it and the list never jumps as it moves (a
///   changing inset was the end-of-list glitch).
/// - run its own animation or timer. Two animations drifting apart was the
///   Team page's grey band.
private struct RidesTabBar<Bar: View, Actions: View>: ViewModifier {
  let bar: () -> Bar
  let actions: () -> Actions
  @Environment(\.tabBarHeight) private var barHeight
  @Environment(\.tabBarSlide) private var slide
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(AppModel.self) private var model

  func body(content: Content) -> some View {
    let compact = model.tabBarCompact
    let shrink = TabBarMetrics.ridingHeight(false) - TabBarMetrics.ridingHeight(compact)
    content.safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(alignment: .trailing, spacing: 12) {
        // The +'s right edge on the bar's, 12pt above it in both states.
        HStack(spacing: 10) { actions() }
          .padding(.trailing, TabBarMetrics.sideInset(compact))
          .offset(y: shrink)
        // A slot of the full height, always: the bar shrinks inside it, so
        // the list's room under it never changes (the end-of-list glitch).
        bar()
          .frame(height: TabBarMetrics.ridingHeight(compact))
          .frame(height: TabBarMetrics.ridingHeight(false), alignment: .bottom)
          .padding(.horizontal, TabBarMetrics.sideInset(compact))
          .padding(.top, 10)
          // The tab bar's height includes 6pt of air above its glass.
          .padding(.bottom, TabBarMetrics.gap - 6 + barHeight)
          .frame(maxWidth: .infinity)
          .background(alignment: .bottom) {
            Rectangle().fill(.bar)
              .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.3)], startPoint: .top, endPoint: .bottom))
              .ignoresSafeArea(edges: .bottom)
          }
      }
      .offset(y: slide)
      .animation(TabBarMotion.animation(reduceMotion), value: slide)
      .animation(TabBarMotion.animation(reduceMotion), value: compact)
    }
  }
}

struct PageHeader<Actions: View>: ViewModifier {
  let title: String
  var backdrop = false
  let actions: () -> Actions
  /// The page draws its bottom stack itself (RidesTabBar).
  var ridesBar = false
  @Environment(\.tabBarHeight) private var barHeight

  func body(content: Content) -> some View {
    content
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1) }
      }
      .modifier(LeadingTitle(title: title))
      .safeAreaInset(edge: .bottom, alignment: .trailing, spacing: 0) {
        if !ridesBar {
        HStack(spacing: 10) { actions() }
          .modifier(FloatingButtonStyle())
          .padding(.trailing, 16)
          .padding(.top, backdrop ? 10 : 0)
          .padding(.bottom, 12 + barHeight)
          .background(alignment: .bottom) {
            if backdrop {
              Rectangle().fill(.bar)
                .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.35)], startPoint: .top, endPoint: .bottom))
                .ignoresSafeArea(edges: .bottom)
            }
          }
        }
      }
  }
}

/// Glass on iOS 26, a plain bordered capsule before it.
private struct FloatingButtonStyle: ViewModifier {
  func body(content: Content) -> some View {
    if #available(iOS 26.0, *) {
      content.buttonStyle(.glass).controlSize(.large)
    } else {
      content.buttonStyle(.bordered).controlSize(.large).buttonBorderShape(.capsule)
    }
  }
}

/// The page's main action as a round button at the bottom: tinted glass,
/// a thumb's width across.
struct HeaderIconButton: View {
  let label: String
  let systemImage: String
  let action: () -> Void

  var body: some View {
    // The same disc as every other add button (AddMenuButton.swift).
    Button(action: action) { PlusDisc(systemImage: systemImage) }
      .buttonStyle(.plain)
      .accessibilityLabel(label)
  }
}

/// The page's main action look: a round tinted button (glass on iOS 26).
struct ProminentRoundButton: ViewModifier {
  func body(content: Content) -> some View {
    content.modifier(Prominent()).buttonBorderShape(.circle)
  }

  private struct Prominent: ViewModifier {
    func body(content: Content) -> some View {
      if #available(iOS 26.0, *) {
        content.buttonStyle(.glassProminent)
      } else {
        content.buttonStyle(.borderedProminent)
      }
    }
  }
}

/// The title as the bar's leading item, without the glass capsule iOS 26
/// draws behind bar items.
private struct LeadingTitle: ViewModifier {
  let title: String

  private var label: some View {
    Text(title)
      .font(TW.title.bold())
      .lineLimit(1)
      .fixedSize()
      .accessibilityAddTraits(.isHeader)
  }

  func body(content: Content) -> some View {
    if #available(iOS 26.0, *) {
      content.toolbar {
        ToolbarItem(placement: .topBarLeading) { label }
          .sharedBackgroundVisibility(.hidden)
      }
    } else {
      content.toolbar {
        ToolbarItem(placement: .topBarLeading) { label }
      }
    }
  }
}

/// Hides the page's title bar while the list is scrolled down and brings it
/// back on any scroll up or at the top, so the content gets the room (the
/// Admin Team page does the same). iOS 18+; earlier, the bar just stays.
///
/// Two things it must ignore, or it fights itself at the bottom of a list
/// (the Unavailabilities glitch: scrolling past the end kept juddering):
/// - the rubber-band past the end. Springing back reads as a scroll up of
///   30pt+, which showed the bar, which shrank the page, which scrolled it
///   again, which hid the bar…
/// - a list only a little taller than the screen. Hiding the bar makes the
///   screen taller, so the list may no longer scroll at all and snaps back
///   up, showing the bar again. Below `minRoom` of scroll, it never tucks.
struct TucksNavBar: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var hidden = false
  /// Where the current scroll direction started. NOT @State: it moves on
  /// almost every frame of a scroll, and each @State write re-ran this
  /// modifier and re-applied the toolbar — the lag on Unavailabilities,
  /// the one tab that tucks its bar. Only `hidden` needs to redraw anything.
  @State private var anchor = Anchor()
  private final class Anchor { var y: CGFloat = 0 }

  /// How far a list must scroll (with the bar shown) before tucking is
  /// worth it: comfortably more than the bar it frees.
  private let minRoom: CGFloat = 160

  private struct Reading: Equatable {
    var y: CGFloat
    var maxY: CGFloat
  }

  func body(content: Content) -> some View {
    if #available(iOS 18.0, *) {
      content
        .onScrollGeometryChange(for: Reading.self) { g in
          let y = g.contentOffset.y + g.contentInsets.top
          let maxY = g.contentSize.height + g.contentInsets.top + g.contentInsets.bottom - g.containerSize.height
          return Reading(y: y, maxY: maxY)
        } action: { _, r in
          var next = hidden
          if r.y <= 4 || r.maxY < minRoom {
            next = false
          } else if r.y >= r.maxY - 1 {
            // At or past the end (the rubber-band): hold whatever it was.
            return
          } else if hidden {
            anchor.y = max(anchor.y, r.y)
            if r.y < anchor.y - 30 { next = false }
          } else {
            anchor.y = min(anchor.y, r.y)
            if r.y > anchor.y + 30 { next = true }
          }
          guard next != hidden else { return }
          anchor.y = r.y
          withAnimation(reduceMotion ? nil : .smooth(duration: 0.25)) { hidden = next }
        }
        .toolbar(hidden ? .hidden : .visible, for: .navigationBar)
    } else {
      content
    }
  }
}
