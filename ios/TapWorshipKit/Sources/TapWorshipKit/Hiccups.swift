import Foundation

/// A small log, kept on this phone only, of the moments the app looked stuck:
/// a page's load still running after `slowLoad`, or a tab swipe still
/// blocking touches after `stuckSwipe` (Dylan 2026-12-22: "frozen on the
/// admin / requests tab"; it couldn't be reproduced, so the next one leaves a
/// trace). No names, no ids, no data — just which page, what happened, how
/// long and when. Nothing is ever sent anywhere; Settings › Preferences shows
/// it, with Copy and Clear.
public enum Hiccups {
  public static let slowLoad = 10.0
  public static let stuckSwipe = 2.0
  /// Only the latest ones are kept.
  public static let limit = 20
  public static let storageKey = "diagnostics.hiccups"

  public struct Entry: Codable, Equatable, Sendable {
    public let at: Date
    /// e.g. "Requests load", "Tab swipe".
    public let what: String
    /// e.g. "still running after 10 s", "finished after 34 s".
    public let detail: String
    public init(at: Date, what: String, detail: String) {
      self.at = at
      self.what = what
      self.detail = detail
    }
  }

  /// The log with `entry` added, newest last, trimmed to `limit`.
  public static func adding(_ entry: Entry, to log: [Entry]) -> [Entry] {
    Array((log + [entry]).suffix(limit))
  }

  public static func decode(_ data: Data?) -> [Entry] {
    guard let data, let log = try? JSONDecoder().decode([Entry].self, from: data) else { return [] }
    return log
  }

  public static func encode(_ log: [Entry]) -> Data? { try? JSONEncoder().encode(log) }

  /// One line each, for Copy: "2026-12-22 11:35:28 · Requests load · still running after 10 s".
  public static func text(_ log: [Entry], timeZone: TimeZone = .current) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = timeZone
    f.dateFormat = "yyyy-MM-dd HH:mm:ss"
    return log.map { "\(f.string(from: $0.at)) · \($0.what) · \($0.detail)" }.joined(separator: "\n")
  }

  /// "10 s", "1 min 5 s".
  public static func seconds(_ s: Double) -> String {
    let whole = Int(s.rounded())
    return whole < 60 ? "\(whole) s" : "\(whole / 60) min \(whole % 60) s"
  }
}
