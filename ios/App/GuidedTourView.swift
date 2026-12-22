import SwiftUI
import TapWorshipKit

// The optional guided tour (Settings › Take a tour; Dylan 2026-12-22). A
// floating card over the dimmed page: a drawn mini phone on top, a kicker and
// one sentence under it, Previous / Next at the bottom. The steps are the
// Kit's (Tour); this file only draws them.
//
// The phone is ONE scene for the whole tour. Each step only says where the
// camera looks and what is lit, so moving between steps is the scene
// animating: the day grows into its card, the + grows into its menu, the
// screen slides to the next tab and the camera pans and zooms with it. Going
// back plays the same animation the other way. Every position below is in
// the phone's own points (a 220 × 460 screen) so SwiftUI can animate them.
//
// With Reduce Motion the scene and text cross-fade instead.

/// How long a step change takes, and its feel: smooth, no bounce.
private let stepAnimation = Animation.spring(duration: 0.5, bounce: 0)

struct GuidedTourView: View {
  let isAdmin: Bool
  let close: () -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var typeSize
  @AccessibilityFocusState private var textFocused: Bool

  @State private var index = 0
  /// Slides the card up on arrival and down on the way out.
  @State private var shown = false
  /// How far the card is being dragged down (dismiss) or sideways (steps).
  @State private var dragDown: CGFloat = 0
  @State private var dragSide: CGFloat = 0
  @State private var dragAxis: Axis?

  private var steps: [Tour.Step] { Tour.steps(isAdmin: isAdmin) }
  private var step: Tour.Step { steps[index] }
  private var animation: Animation { reduceMotion ? .easeInOut(duration: 0.25) : stepAnimation }

  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .bottom) {
        // The page behind stays visible, heavily dimmed. A tap closes.
        Color.black
          .opacity(shown ? 0.55 * (1 - min(dragDown / 400, 1)) : 0)
          .ignoresSafeArea()
          .onTapGesture { dismiss() }
          .accessibilityHidden(true)

        card(height: cardHeight(in: geo.size))
          .padding(.horizontal, 10)
          .padding(.bottom, 8)
          .offset(y: shown ? dragDown : geo.size.height)
      }
    }
    .sensoryFeedback(.selection, trigger: index)
    .onAppear {
      withAnimation(.spring(duration: 0.45, bounce: 0)) { shown = true }
      textFocused = true
    }
  }

  /// The card never changes size between steps: about the bottom half.
  private func cardHeight(in size: CGSize) -> CGFloat {
    // At the accessibility text sizes the card takes more of the screen,
    // so the drawing keeps some room above the bigger words.
    let share: CGFloat = typeSize.isAccessibilitySize ? 0.8 : 0.56
    return min(max(size.height * share, 420), size.height - 60)
  }

  // MARK: Card

  private func card(height: CGFloat) -> some View {
    VStack(spacing: 0) {
      // The scene takes whatever room the text leaves; at the largest text
      // sizes it shrinks, and the words and buttons never clip.
      GeometryReader { geo in
        TourScene(spot: step.spot, size: geo.size)
          // Reduce Motion: a new scene per step, cross-faded.
          .id(reduceMotion ? index : -1)
          .transition(.opacity)
      }
      .frame(minHeight: 0)
      .layoutPriority(0)
      .accessibilityHidden(true)

      words
        .padding(.horizontal, 24)
        .padding(.top, 18)
        .layoutPriority(1)

      buttons
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 20)
        .layoutPriority(1)
    }
    .frame(height: height)
    .frame(maxWidth: 520)
    .background(Color.twPage, in: RoundedRectangle(cornerRadius: 36, style: .continuous))
    .clipShape(RoundedRectangle(cornerRadius: 36, style: .continuous))
    .overlay(alignment: .topTrailing) { closeButton }
    .shadow(color: .black.opacity(0.25), radius: 24, y: 8)
    .offset(x: dragSide)
    .gesture(drag)
    .accessibilityAction(.escape) { dismiss() }
  }

  /// The kicker and the sentence. Every step's words are laid out (hidden)
  /// under the current one, so the block is as tall as the tallest step and
  /// the card doesn't jump.
  private var words: some View {
    ZStack {
      ForEach(steps.indices, id: \.self) { i in
        wordBlock(steps[i]).hidden()
      }
      wordBlock(step)
        .id(index)
        .transition(.opacity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(step.kicker). \(step.sentence)")
        .accessibilityHint("Step \(index + 1) of \(steps.count)")
        .accessibilityFocused($textFocused)
    }
  }

  private func wordBlock(_ step: Tour.Step) -> some View {
    VStack(spacing: 6) {
      Text(step.kicker)
        .font(TW.subheadline)
        .foregroundStyle(.secondary)
      Text(step.sentence)
        .font(TW.title3.weight(.semibold))
        .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
        .minimumScaleFactor(0.8)
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .fixedSize(horizontal: false, vertical: true)
  }

  private var buttons: some View {
    HStack(spacing: 10) {
      if Tour.showsPrevious(at: index) {
        Button { go(to: index - 1) } label: {
          Text("Previous").frame(maxWidth: .infinity, minHeight: 50)
        }
        .buttonStyle(TourButtonStyle(filled: false))
        .transition(reduceMotion ? .opacity : .move(edge: .leading).combined(with: .opacity))
      }
      Button {
        if index == steps.count - 1 { dismiss() } else { go(to: index + 1) }
      } label: {
        // Both titles laid out, so Next → Done doesn't resize the button.
        ZStack {
          Text("Next").hidden()
          Text("Done").hidden()
          Text(Tour.primaryTitle(at: index, of: steps.count))
        }
        .frame(maxWidth: .infinity, minHeight: 50)
      }
      .buttonStyle(TourButtonStyle(filled: true))
    }
    .font(TW.headline)
    // One line each: at the largest sizes the words shrink, never wrap.
    .lineLimit(1)
    .minimumScaleFactor(0.5)
  }

  private var closeButton: some View {
    Button(action: dismiss) {
      Image(systemName: "xmark")
        .font(.system(size: 13, weight: .bold))
        .foregroundStyle(.secondary)
        .frame(width: 30, height: 30)
        .background(.regularMaterial, in: Circle())
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .padding(8)
    .accessibilityLabel("Close tour")
  }

  // MARK: Moving

  private func go(to target: Int) {
    let next = Tour.clamp(target, count: steps.count)
    guard next != index else { return }
    withAnimation(animation) { index = next }
    // VoiceOver reads the new step.
    textFocused = false
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { textFocused = true }
  }

  private func dismiss() {
    withAnimation(.spring(duration: 0.35, bounce: 0)) {
      shown = false
      dragDown = 0
    } completion: {
      close()
    }
  }

  /// Down follows the finger and closes past a point; sideways steps.
  private var drag: some Gesture {
    // Measured on the screen: the card moves with the finger, so in its
    // own space the drag would read as barely moving.
    DragGesture(minimumDistance: 12, coordinateSpace: .global)
      .onChanged { value in
        let t = value.translation
        if dragAxis == nil { dragAxis = abs(t.height) > abs(t.width) ? .vertical : .horizontal }
        if dragAxis == .vertical {
          dragDown = max(0, t.height)
        } else {
          // A little give, so the card says "this way" without leaving.
          dragSide = t.width * 0.25
        }
      }
      .onEnded { value in
        defer { dragAxis = nil }
        if dragAxis == .vertical {
          if value.translation.height > 90 || value.predictedEndTranslation.height > 220 {
            dismiss()
          } else {
            withAnimation(stepAnimation) { dragDown = 0 }
          }
        } else {
          let dx = value.predictedEndTranslation.width
          withAnimation(stepAnimation) { dragSide = 0 }
          if dx < -80 { go(to: index + 1) } else if dx > 80 { go(to: index - 1) }
        }
      }
  }
}

/// Opens the tour cover with no system slide (the card slides itself).
func withoutSystemSlide(_ change: () -> Void) {
  var quiet = Transaction()
  quiet.disablesAnimations = true
  withTransaction(quiet, change)
}

extension View {
  /// Presents the tour over everything. It draws its own dimmed backdrop and
  /// slides its own card in, so the cover itself comes and goes with no
  /// system slide.
  func guidedTour(isPresented: Binding<Bool>, isAdmin: Bool) -> some View {
    fullScreenCover(isPresented: Binding(
      get: { isPresented.wrappedValue },
      set: { newValue in
        var quiet = Transaction()
        quiet.disablesAnimations = true
        withTransaction(quiet) { isPresented.wrappedValue = newValue }
      }
    )) {
      GuidedTourView(isAdmin: isAdmin) {
        var quiet = Transaction()
        quiet.disablesAnimations = true
        withTransaction(quiet) { isPresented.wrappedValue = false }
      }
      .presentationBackground(.clear)
    }
  }
}

/// Next is the accent, filled; Previous is outlined.
private struct TourButtonStyle: ButtonStyle {
  let filled: Bool
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(filled ? Color.white : Color.primary)
      .background {
        Capsule().fill(filled ? Color.twAccent : Color.clear)
        if !filled { Capsule().strokeBorder(Color.twBorder, lineWidth: 1.5) }
      }
      .contentShape(Capsule())
      .opacity(configuration.isPressed ? 0.75 : 1)
      .scaleEffect(configuration.isPressed ? 0.98 : 1)
  }
}

// MARK: - The scene

/// The mini phone, drawn. One continuous scene: `spot` only moves the camera
/// and changes what is lit, grown or shown.
private struct TourScene: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let spot: Tour.Spot
  /// The room the card gives the drawing.
  let size: CGSize

  /// The phone's screen, in its own points.
  static let screen = CGSize(width: 220, height: 460)
  private var W: CGFloat { Self.screen.width }
  private var H: CGFloat { Self.screen.height }

  /// Which tab the phone is on: Calendar, Availability, Admin.
  private var tab: Int {
    switch spot {
    case .day, .confirm, .cover: 0
    case .addMenu, .submit: 1
    case .approve, .qrCode: 2
    }
  }

  /// Where the camera looks (in screen points) and how close.
  private var camera: (focus: CGPoint, zoom: CGFloat) {
    switch spot {
    case .day: (CGPoint(x: 110, y: 150), 1.0)
    case .confirm: (CGPoint(x: 90, y: 310), 1.3)
    case .cover: (CGPoint(x: 140, y: 310), 1.3)
    case .addMenu: (CGPoint(x: 140, y: 90), 1.3)
    case .submit: (CGPoint(x: 130, y: 330), 1.15)
    case .approve: (CGPoint(x: 140, y: 110), 1.3)
    case .qrCode: (CGPoint(x: 110, y: 320), 1.1)
    }
  }

  var body: some View {
    // At zoom 1 the phone sits inside the card with room either side.
    let scale = size.width / (W + 110) * camera.zoom
    let focus = camera.focus
    phone
      .scaleEffect(scale, anchor: .topLeading)
      .offset(x: size.width / 2 - focus.x * scale, y: size.height * 0.58 - focus.y * scale)
      .frame(width: size.width, height: size.height, alignment: .topLeading)
      .clipped()
      // Fade the phone into the card at the bottom so it reads as a crop.
      .mask {
        LinearGradient(stops: [.init(color: .black, location: 0.82), .init(color: .clear, location: 1)],
                       startPoint: .top, endPoint: .bottom)
      }
  }

  // MARK: Phone

  private var phone: some View {
    ZStack(alignment: .topLeading) {
      // The three tabs side by side; the phone slides between them.
      ZStack(alignment: .topLeading) {
        calendarTab
        availabilityTab.offset(x: W)
        adminTab.offset(x: W * 2)
      }
      .offset(x: -CGFloat(tab) * W)
      .frame(width: W, height: H, alignment: .topLeading)
      .clipShape(RoundedRectangle(cornerRadius: 30, style: .continuous))

      tabBar
    }
    .frame(width: W, height: H, alignment: .topLeading)
    .background(Color.twPage, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 34, style: .continuous)
        .strokeBorder(Color.primary.opacity(0.14), lineWidth: 7)
        .padding(-7)
    }
  }

  // MARK: Pieces

  /// Lit = the accent; everything else is dimmed.
  private func tone(_ lit: Bool) -> Color { lit ? .twAccent : Color.primary.opacity(0.10) }
  private var faint: Color { Color.primary.opacity(0.07) }

  /// A filled shape at a place, in screen points.
  private func block(_ r: CGRect, _ color: Color, radius: CGFloat = 5) -> some View {
    RoundedRectangle(cornerRadius: radius, style: .continuous)
      .fill(color)
      .frame(width: r.width, height: r.height)
      .offset(x: r.minX, y: r.minY)
  }

  /// A page title, as a bar.
  private func title(width: CGFloat) -> some View {
    block(CGRect(x: 14, y: 36, width: width, height: 14), Color.primary.opacity(0.16), radius: 4)
  }

  private var tabBar: some View {
    ZStack(alignment: .topLeading) {
      block(CGRect(x: 14, y: H - 46, width: W - 28, height: 34), Color.primary.opacity(0.06), radius: 17)
      ForEach(0..<4, id: \.self) { i in
        block(CGRect(x: 32 + CGFloat(i) * 46, y: H - 37, width: 18, height: 16),
              i == min(tab, 3) ? Color.primary.opacity(0.28) : Color.primary.opacity(0.12), radius: 4)
      }
    }
  }

  // Calendar: the month grid; the lit day grows into its card.

  private static let dayCol = 3, dayRow = 2
  private func cell(_ col: Int, _ row: Int) -> CGRect {
    CGRect(x: 14 + CGFloat(col) * 28, y: 74 + CGFloat(row) * 30, width: 24, height: 24)
  }
  private var cardOpen: Bool { spot == .confirm || spot == .cover }
  private var cardRect: CGRect { CGRect(x: 12, y: 238, width: W - 24, height: 150) }

  private var calendarTab: some View {
    ZStack(alignment: .topLeading) {
      title(width: 70)
      ForEach(0..<35, id: \.self) { i in
        let col = i % 7, row = i / 7
        if !(col == Self.dayCol && row == Self.dayRow) {
          block(cell(col, row), faint, radius: 6)
        }
      }
      // The day, which IS the card: one shape growing from cell to card.
      let r = cardOpen ? cardRect : cell(Self.dayCol, Self.dayRow)
      block(r, cardOpen ? Color.primary.opacity(0.06) : tone(spot == .day), radius: cardOpen ? 16 : 6)
      // The card's insides arrive as it opens.
      ZStack(alignment: .topLeading) {
        block(CGRect(x: 26, y: 254, width: 110, height: 12), Color.primary.opacity(0.18), radius: 4)
        block(CGRect(x: 26, y: 274, width: 72, height: 9), Color.primary.opacity(0.10), radius: 4)
        block(CGRect(x: 26, y: 292, width: 150, height: 9), Color.primary.opacity(0.10), radius: 4)
        // Confirm | Request cover
        pill(CGRect(x: 24, y: 326, width: 82, height: 32), lit: spot == .confirm, symbol: "checkmark")
        pill(CGRect(x: 114, y: 326, width: 82, height: 32), lit: spot == .cover, symbol: "arrow.triangle.2.circlepath")
      }
      .opacity(cardOpen ? 1 : 0)
      .scaleEffect(cardOpen ? 1 : 0.6, anchor: UnitPoint(x: 0.45, y: 0.1))
    }
  }

  /// A button in the drawing: an outline when dim, the accent when lit.
  private func pill(_ r: CGRect, lit: Bool, symbol: String) -> some View {
    ZStack {
      Capsule().fill(lit ? Color.twAccent : Color.primary.opacity(0.08))
      Image(systemName: symbol)
        .font(.system(size: 12, weight: .bold))
        .foregroundStyle(lit ? Color.white : Color.primary.opacity(0.3))
    }
    .frame(width: r.width, height: r.height)
    .offset(x: r.minX, y: r.minY)
  }

  // Availability: the + grows into its menu; the form bar's Submit.

  private var menuOpen: Bool { spot == .addMenu }
  private var plusRect: CGRect { CGRect(x: W - 40, y: 30, width: 26, height: 26) }
  private var menuRect: CGRect { CGRect(x: W - 156, y: 30, width: 142, height: 104) }

  private var availabilityTab: some View {
    ZStack(alignment: .topLeading) {
      title(width: 96)
      // The month as a heatmap, dimmed.
      ForEach(0..<35, id: \.self) { i in
        block(cell(i % 7, i / 7), Color.primary.opacity([0.05, 0.09, 0.05, 0.14, 0.05][i % 5]), radius: 6)
      }
      // The form bar, above the tab bar, with Submit.
      block(CGRect(x: 12, y: 380, width: W - 24, height: 40), Color.primary.opacity(0.07), radius: 20)
      block(CGRect(x: 26, y: 395, width: 92, height: 10), Color.primary.opacity(0.14), radius: 4)
      pill(CGRect(x: W - 76, y: 386, width: 58, height: 28), lit: spot == .submit, symbol: "paperplane.fill")

      // The +, which IS the menu: one shape growing from circle to menu.
      // It grows once the screen has slid here (and closes before it slides
      // away), so the grow isn't lost in the pan.
      let r = menuOpen ? menuRect : plusRect
      Group {
        block(r, menuOpen ? Color.twCard : tone(false), radius: menuOpen ? 14 : 13)
          .shadow(color: .black.opacity(menuOpen ? 0.18 : 0), radius: 10, y: 4)
        Image(systemName: "plus")
          .font(.system(size: 13, weight: .bold))
          .foregroundStyle(Color.primary.opacity(0.4))
          .frame(width: plusRect.width, height: plusRect.height)
          .offset(x: plusRect.minX, y: plusRect.minY)
          .opacity(menuOpen ? 0 : 1)
      }
      .animation(menuAnimation, value: menuOpen)
      // Block a day · Every week · Import from Google, lit together.
      ZStack(alignment: .topLeading) {
        ForEach(0..<3, id: \.self) { i in
          let y = menuRect.minY + 14 + CGFloat(i) * 30
          block(CGRect(x: menuRect.minX + 14, y: y, width: 16, height: 16), Color.twAccent, radius: 4)
          block(CGRect(x: menuRect.minX + 38, y: y + 4, width: [70, 58, 84][i], height: 9), Color.primary.opacity(0.35), radius: 4)
        }
      }
      .opacity(menuOpen ? 1 : 0)
      .scaleEffect(menuOpen ? 1 : 0.4, anchor: .topTrailing)
      .animation(menuAnimation, value: menuOpen)
    }
  }

  /// The menu's own timing: after the slide in, straight away going out.
  private var menuAnimation: Animation? {
    if reduceMotion { return nil }
    return menuOpen ? stepAnimation.delay(0.22) : stepAnimation
  }

  // Admin: a cover waiting for approval; the invite drawer's QR code.

  private var qrOpen: Bool { spot == .qrCode }

  private var adminTab: some View {
    ZStack(alignment: .topLeading) {
      title(width: 60)
      ForEach(0..<3, id: \.self) { i in
        let y = 72 + CGFloat(i) * 62
        block(CGRect(x: 12, y: y, width: W - 24, height: 54), Color.primary.opacity(0.05), radius: 12)
        block(CGRect(x: 24, y: y + 14, width: 26, height: 26), Color.primary.opacity(0.12), radius: 13)
        block(CGRect(x: 58, y: y + 15, width: 70, height: 10), Color.primary.opacity(0.16), radius: 4)
        block(CGRect(x: 58, y: y + 31, width: 50, height: 8), Color.primary.opacity(0.09), radius: 4)
        pill(CGRect(x: W - 78, y: y + 13, width: 56, height: 28),
             lit: spot == .approve && i == 0, symbol: "checkmark")
      }
      // The invite drawer slides up over the list.
      ZStack(alignment: .topLeading) {
        block(CGRect(x: 0, y: 220, width: W, height: H - 220), Color.twCard, radius: 24)
        block(CGRect(x: W / 2 - 18, y: 230, width: 36, height: 5), Color.primary.opacity(0.2), radius: 3)
        qrCode(CGRect(x: W / 2 - 60, y: 258, width: 120, height: 120))
        block(CGRect(x: W / 2 - 46, y: 392, width: 92, height: 10), Color.primary.opacity(0.14), radius: 4)
      }
      .offset(y: qrOpen ? 0 : H)
    }
  }

  /// A QR-ish pattern in the accent: three finder squares and a fixed scatter.
  private func qrCode(_ r: CGRect) -> some View {
    let n = 15, s = r.width / CGFloat(n)
    let bits: [Bool] = (0..<(n * n)).map { i in
      let x = i % n, y = i / n
      // The three corner squares: a ring with a dot in the middle.
      for (fx, fy) in [(0, 0), (n - 5, 0), (0, n - 5)] where (fx..<fx + 5).contains(x) && (fy..<fy + 5).contains(y) {
        let lx = x - fx, ly = y - fy
        return lx == 0 || lx == 4 || ly == 0 || ly == 4 || (lx == 2 && ly == 2)
      }
      // A gap round each square, then a fixed scatter.
      let nearFinder = (x < 6 && y < 6) || (x >= n - 6 && y < 6) || (x < 6 && y >= n - 6)
      return !nearFinder && (x * 7 + y * 13 + x * y) % 3 == 0
    }
    return ZStack(alignment: .topLeading) {
      block(r.insetBy(dx: -8, dy: -8), Color.white, radius: 10)
      ForEach(0..<(n * n), id: \.self) { i in
        if bits[i] {
          Rectangle().fill(Color.twAccent)
            .frame(width: s, height: s)
            .offset(x: r.minX + CGFloat(i % n) * s, y: r.minY + CGFloat(i / n) * s)
        }
      }
    }
  }
}

#Preview("Tour, member") {
  Color.gray.overlay { GuidedTourView(isAdmin: false) {} }
}

#Preview("Tour, admin") {
  Color.gray.overlay { GuidedTourView(isAdmin: true) {} }
}
