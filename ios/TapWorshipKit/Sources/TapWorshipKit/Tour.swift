import Foundation

/// The guided tour (Dylan 2026-12-22: "an optional guided tour that you can
/// find in settings", then "It should default open for peoples first time
/// using the app"). Settings › Take a tour opens it any time; it also opens
/// by itself ONCE per account on a device, the first time (`firstRun`). It
/// always starts at the first step.
///
/// One step = a small grey kicker, one sentence, and which part of the
/// drawn scene is lit. The words avoid "set" (it may be renamed).
public enum Tour {
  /// The part of the scene a step lights up. The app draws the scene
  /// (GuidedTourView); this only says where the camera goes.
  public enum Spot: String, CaseIterable, Sendable {
    /// One day on the month grid.
    case day
    /// The day grown into its card, Confirm lit.
    case confirm
    /// The same card, Request cover lit.
    case cover
    /// The + grown into its menu (Block a day, Every week, Import from Google).
    case addMenu
    /// The form bar, Submit lit.
    case submit
    /// Admin › Approvals: a waiting cover, Approve lit.
    case approve
    /// The invite drawer's QR code.
    case qrCode
  }

  public struct Step: Equatable, Sendable {
    public let kicker: String
    public let sentence: String
    public let spot: Spot
  }

  /// Everyone's steps.
  public static let memberSteps: [Step] = [
    Step(kicker: "It starts here", sentence: "Every time you're serving, in one calendar", spot: .day),
    Step(kicker: "You're on", sentence: "Tap a day to see the details and confirm", spot: .confirm),
    Step(kicker: "Can't make it?", sentence: "Ask for cover and your team gets notified", spot: .cover),
    Step(kicker: "Going away?", sentence: "Block a day, repeat weekly or import from Google", spot: .addMenu),
    Step(kicker: "All filled in?", sentence: "Pick the form and submit your availability", spot: .submit),
  ]

  /// An admin's extra steps, after everyone's. Checked against the app:
  /// Approve is a swipe on the Approvals list (covers and trades both wait
  /// there), and scanning an invite QR code joins at once, no key to type.
  public static let adminSteps: [Step] = [
    Step(kicker: "Requests", sentence: "Approve covers and trades with one swipe", spot: .approve),
    Step(kicker: "Grow the team", sentence: "Show your QR code and they're in", spot: .qrCode),
  ]

  /// The tour for someone: admins (of any org) get the two extra steps.
  public static func steps(isAdmin: Bool) -> [Step] {
    isAdmin ? memberSteps + adminSteps : memberSteps
  }

  /// The main button's words on step `index` of `count`.
  public static func primaryTitle(at index: Int, of count: Int) -> String {
    index >= count - 1 ? "Done" : "Next"
  }

  /// Previous shows from the second step on.
  public static func showsPrevious(at index: Int) -> Bool { index > 0 }

  // MARK: Opening by itself

  /// What the app does about the tour as the first signed-in screen settles.
  public enum FirstRun: Equatable, Sendable {
    /// Open it now (and remember it was shown, however it's closed).
    case open
    /// Remember it as shown without opening: they were already using the
    /// app before the tour existed.
    case markSeen
    /// Not this time: nothing is remembered, so a later clean launch can open it.
    case notNow
    /// Already shown on this device for this account.
    case done
  }

  /// The rule, in order:
  /// - shown before for this account on this device → never again;
  /// - signed in already when this build was first launched (an update, not
  ///   a new person) → mark it shown, don't open;
  /// - no org yet (the join screen is up) → not yet;
  /// - opened from a notification or a link, or anything else is showing
  ///   (a sheet, the notifications prompt) → not this launch;
  /// - otherwise open it.
  public static func firstRun(
    seen: Bool,
    signedInBeforeTour: Bool,
    hasOrg: Bool,
    openedFromLink: Bool,
    somethingShowing: Bool
  ) -> FirstRun {
    if seen { return .done }
    if signedInBeforeTour { return .markSeen }
    if !hasOrg || openedFromLink || somethingShowing { return .notNow }
    return .open
  }

  /// Where "shown" is remembered: per account, so it survives signing out
  /// and back in, and a second person on the phone still gets theirs.
  public static func seenKey(userID: String) -> String { "tour.seen.\(userID)" }
  /// Set on the first launch of a build that has the tour. Missing at launch
  /// = this is that first launch, and whoever is signed in then is updating.
  public static let installedKey = "tour.installed"
  /// Who was signed in at that first launch (they're updating, not new).
  public static let updatedUserKey = "tour.updatedUser"

  /// A step to move to, kept inside the tour (a swipe past either end stays).
  public static func clamp(_ index: Int, count: Int) -> Int {
    min(max(index, 0), max(count - 1, 0))
  }
}
