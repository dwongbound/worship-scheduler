import SwiftUI

/// The one way a sheet is framed (Dylan's conventions): an × at the top
/// right to close, and its one action as a full-width button pinned at the
/// bottom, labelled with a word or two. Sheets that only show something
/// pass no action.
extension View {
  func sheetChrome(
    closeDisabled: Bool = false,
    close: @escaping () -> Void,
    action: String? = nil,
    busy: Bool = false,
    actionDisabled: Bool = false,
    perform: @escaping () -> Void = {}
  ) -> some View {
    modifier(SheetChrome(
      closeDisabled: closeDisabled, close: close, action: action,
      busy: busy, actionDisabled: actionDisabled, perform: perform
    ))
  }
}

private struct SheetChrome: ViewModifier {
  let closeDisabled: Bool
  let close: () -> Void
  let action: String?
  let busy: Bool
  let actionDisabled: Bool
  let perform: () -> Void

  func body(content: Content) -> some View {
    content
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(action: close) { Image(systemName: "xmark") }
            .accessibilityLabel("Close")
            .disabled(closeDisabled)
        }
      }
      .safeAreaInset(edge: .bottom) {
        if let action {
          // While it's saving it keeps its colour under the spinner; grey is
          // only for "you can't do this yet".
          Button { if !busy { perform() } } label: {
            if busy { ProgressView().tint(.white).accessibilityLabel("Saving") } else { Text(action) }
          }
          .buttonStyle(ActionButtonStyle(kind: .primary))
          .disabled(actionDisabled && !busy)
          .padding(.horizontal, 16)
          .padding(.top, 10)
          .padding(.bottom, 8)
          // A bar of its own, so rows scrolling under the button don't read
          // through it.
          .background(Color.twPage)
        }
      }
  }
}
