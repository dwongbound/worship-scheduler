import SwiftUI
import TapWorshipKit

/// The app side of `Hiccups`: writes the log to this phone's UserDefaults.
@MainActor
enum HiccupLog {
  static func record(_ what: String, _ detail: String) {
    let defaults = UserDefaults.standard
    let log = Hiccups.adding(
      .init(at: .now, what: what, detail: detail),
      to: Hiccups.decode(defaults.data(forKey: Hiccups.storageKey))
    )
    defaults.set(Hiccups.encode(log), forKey: Hiccups.storageKey)
  }

  static var entries: [Hiccups.Entry] { Hiccups.decode(UserDefaults.standard.data(forKey: Hiccups.storageKey)) }
  static func clear() { UserDefaults.standard.removeObject(forKey: Hiccups.storageKey) }

  /// Runs a page's load; if it's still going after `Hiccups.slowLoad`, notes
  /// that, and again how long it took (or that it was abandoned) when it ends.
  static func watch(_ page: String, _ load: () async -> Void) async {
    let started = Date.now
    var slow = false
    let watchdog = Task { @MainActor in
      try? await Task.sleep(for: .seconds(Hiccups.slowLoad))
      guard !Task.isCancelled else { return }
      slow = true
      record("\(page) load", "still running after \(Hiccups.seconds(Hiccups.slowLoad))")
    }
    await load()
    watchdog.cancel()
    if slow {
      let took = Hiccups.seconds(Date.now.timeIntervalSince(started))
      record("\(page) load", Task.isCancelled ? "abandoned after \(took)" : "finished after \(took)")
    }
  }
}

/// Settings › Preferences: the log, only while there is something in it.
struct HiccupSection: View {
  @State private var entries = HiccupLog.entries

  var body: some View {
    if !entries.isEmpty {
      Section {
        ForEach(Array(entries.reversed().enumerated()), id: \.offset) { _, entry in
          VStack(alignment: .leading, spacing: 2) {
            Text(entry.what).font(TW.subheadline)
            Text("\(entry.detail) · \(entry.at.formatted(date: .abbreviated, time: .shortened))")
              .font(TW.footnote).foregroundStyle(.secondary)
          }
        }
        Button("Copy") { UIPasteboard.general.string = Hiccups.text(entries) }
        Button("Clear", role: .destructive) {
          HiccupLog.clear()
          entries = []
        }
      } header: {
        Text("Diagnostics")
      } footer: {
        Text("Times the app looked stuck. Kept on this phone only; nothing is sent.")
      }
    }
  }
}
