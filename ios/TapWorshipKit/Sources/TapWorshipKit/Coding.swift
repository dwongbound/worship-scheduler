import Foundation

public enum TapWorship {
  /// The ONE decoder for anything coming off the API.
  ///
  /// `.iso8601` alone is wrong here and fails loudly: `JSON.stringify` of a
  /// JavaScript Date emits milliseconds (`2026-10-11T17:00:00.000Z`), and
  /// Foundation's built-in ISO-8601 strategy rejects fractional seconds
  /// outright. Every date on every route arrives that way, so a decoder
  /// without this parses nothing at all.
  ///
  /// Both spellings are accepted rather than just the one Prisma happens to
  /// send today: a hand-written route that builds its own `toISOString()` or
  /// trims the milliseconds shouldn't be a crash on a device you can't
  /// hot-fix.
  public static func makeDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom { decoder in
      let text = try decoder.singleValueContainer().decode(String.self)
      guard let date = parseISO8601(text) else {
        throw DecodingError.dataCorrupted(
          .init(
            codingPath: decoder.codingPath,
            debugDescription: "Not an ISO-8601 date: \(text)"
          )
        )
      }
      return date
    }
    return decoder
  }

  /// Dates go back out the way they came in, milliseconds included, so a
  /// round-trip through this client can't quietly reformat a timestamp.
  public static func makeEncoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .custom { date, encoder in
      var container = encoder.singleValueContainer()
      try container.encode(withFractional.string(from: date))
    }
    return encoder
  }

  // Two formatters, because one ISO8601DateFormatter cannot accept both
  // forms: `.withFractionalSeconds` makes the fraction REQUIRED, not optional.
  private static let withFractional: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }()

  private static let withoutFractional: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
  }()

  public static func parseISO8601(_ text: String) -> Date? {
    parsePlainUTC(text) ?? withFractional.date(from: text) ?? withoutFractional.date(from: text)
  }

  /// The one spelling the API sends, `2026-10-11T17:00:00.000Z` (or without
  /// the milliseconds), read digit by digit: a page holds hundreds of dates,
  /// and the formatters took half its decoding time or more. nil for
  /// anything else, odd or invalid, which is left to the formatters.
  static func parsePlainUTC(_ text: String) -> Date? {
    let c = Array(text.utf8)
    func has(_ mark: Character, at i: Int) -> Bool { c[i] == mark.asciiValue }
    /// The digits in `range` as a number, or nil if one isn't a digit.
    func number(_ range: Range<Int>) -> Int? {
      var n = 0
      for i in range {
        guard c[i] >= 48, c[i] <= 57 else { return nil }
        n = n * 10 + Int(c[i] - 48)
      }
      return n
    }
    guard c.count == 24 || c.count == 20, has("Z", at: c.count - 1),
          has("-", at: 4), has("-", at: 7), has("T", at: 10), has(":", at: 13), has(":", at: 16),
          let year = number(0..<4), let month = number(5..<7), let day = number(8..<10),
          let hour = number(11..<13), let minute = number(14..<16), let second = number(17..<19),
          year >= 1900, (1...12).contains(month), hour < 24, minute < 60, second < 60
    else { return nil }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
    let monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    guard (1...monthDays[month - 1]).contains(day) else { return nil }
    var millis = 0
    if c.count == 24 {
      guard has(".", at: 19), let fraction = number(20..<23) else { return nil }
      millis = fraction
    }
    // Days since 1970: whole years, their leap days, whole months, days.
    let before = year - 1
    let leapDays = before / 4 - before / 100 + before / 400 - 477
    let days = (year - 1970) * 365 + leapDays + monthDays[..<(month - 1)].reduce(0, +) + day - 1
    let seconds = ((days * 24 + hour) * 60 + minute) * 60 + second
    return Date(timeIntervalSince1970: Double(seconds * 1000 + millis) / 1000)
  }
}
