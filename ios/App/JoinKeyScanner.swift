import SwiftUI
import TapWorshipKit
import VisionKit

/// "Enter key | Scan QR" on the join screens (Dylan 2026-12-22): the camera,
/// looking for an invite QR (Admin › Team › Invite). A join link or a bare
/// key is handed to `found` once.
struct JoinKeyScanner: View {
  let found: (String) -> Void

  @State private var denied = false

  var body: some View {
    Group {
      if !DataScannerViewController.isSupported {
        note("This device can't scan codes. Enter the key instead.")
      } else if denied || !DataScannerViewController.isAvailable {
        VStack(spacing: 10) {
          note("Rotaly needs the camera to scan a code.")
          Button("Open Settings") {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
          }
          .buttonStyle(.borderedProminent)
          .tint(Color.twAccent)
        }
      } else {
        QRScannerView(found: found)
          .overlay {
            // The viewfinder.
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .strokeBorder(.white.opacity(0.9), lineWidth: 3)
              .padding(40)
              .allowsHitTesting(false)
          }
      }
    }
    .frame(maxWidth: .infinity)
    .frame(height: 300)
    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    .task {
      // Ask once; a refusal shows the Settings note instead.
      if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
        denied = !(await AVCaptureDevice.requestAccess(for: .video))
      } else {
        denied = AVCaptureDevice.authorizationStatus(for: .video) != .authorized
      }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text)
      .font(TW.subheadline)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .padding()
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.twFill)
  }
}

import AVFoundation

/// VisionKit's live scanner, QR codes only.
private struct QRScannerView: UIViewControllerRepresentable {
  let found: (String) -> Void

  func makeUIViewController(context: Context) -> DataScannerViewController {
    let scanner = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])],
      qualityLevel: .balanced,
      isHighlightingEnabled: true
    )
    scanner.delegate = context.coordinator
    try? scanner.startScanning()
    return scanner
  }

  func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

  static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
    controller.stopScanning()
  }

  func makeCoordinator() -> Coordinator { Coordinator(found: found) }

  final class Coordinator: NSObject, DataScannerViewControllerDelegate {
    let found: (String) -> Void
    private var done = false
    init(found: @escaping (String) -> Void) { self.found = found }

    func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
      guard !done else { return }
      for case .barcode(let code) in items {
        if let text = code.payloadStringValue, let key = JoinKey.parse(scanned: text) {
          done = true
          scanner.stopScanning()
          found(key)
          return
        }
      }
    }
  }
}

/// The two ways in, as a segmented switch above the join form.
enum JoinMode: String, CaseIterable, Identifiable {
  case enter = "Enter key"
  case scan = "Scan QR"
  var id: Self { self }
}
