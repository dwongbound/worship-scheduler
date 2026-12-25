import Foundation
#if canImport(FoundationNetworking)
// Linux keeps URLSession/URLRequest in a separate module; on Apple platforms
// they're part of Foundation and this import doesn't exist.
import FoundationNetworking
#endif

// The one way the app talks to the server. Every request goes through
// `makeRequest`, which is pure — so the headers, the bearer token and the
// body shape are checked in `swift run Checks` without a network.

public enum APIError: Error, Equatable, Sendable {
  /// 401: the token is missing, expired, forged, or its account is gone. The
  /// app's answer is always the same — back to sign-in.
  case unauthorized
  /// Any other non-2xx, with the server's own `{ error }` text when it sent one.
  case server(status: Int, message: String?)
  /// The request never got an answer (offline, timed out, DNS).
  case network(String)
  /// An answer arrived that doesn't match the shapes in Models.swift — a bug,
  /// on one side or the other.
  case decoding(String)
  /// A read-only build refused to send a write (see `ReadOnly`). Nothing
  /// reached the server.
  case readOnly
  /// A new Google/Apple sign-in whose name matches someone already here —
  /// most likely the same person on another address. Ask before going on.
  case nameConflicts([ExistingAccount])

  /// Words for a person, not a developer.
  public var message: String {
    switch self {
    case .unauthorized: "You've been signed out. Sign in again to continue."
    case .server(_, let message?) where !message.isEmpty: message
    case .server: "Something went wrong on our end. Try again in a moment."
    case .network: "Can't reach TapWorship. Check your connection and try again."
    case .decoding: "TapWorship sent something this version of the app doesn't understand. Updating the app may fix it."
    case .nameConflicts: "An account with that name already exists."
    case .readOnly: "This is a read-only preview of TapWorship. Make this change on tapworship.com for now."
    }
  }
}

/// What actually moves bytes. URLSession in the app; a closure in Checks.
public typealias HTTPTransport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

public struct APIClient: Sendable {
  public let baseURL: URL
  /// Refuse every write before it leaves the phone (see `ReadOnly`).
  public let readOnly: Bool
  private let token: @Sendable () -> String?
  private let transport: HTTPTransport

  public init(
    baseURL: URL,
    readOnly: Bool = false,
    token: @escaping @Sendable () -> String?,
    transport: @escaping HTTPTransport = { try await URLSession.shared.data(for: $0) }
  ) {
    self.baseURL = baseURL
    self.readOnly = readOnly
    self.token = token
    self.transport = transport
  }

  // MARK: Routes

  public func signIn(username: String, password: String) async throws -> MobileSession {
    struct Body: Encodable { let username: String; let password: String }
    return try await send("POST", "/api/mobile/session", body: Body(username: username, password: password), authorized: false)
  }

  /// Google or Apple: the provider's ID token, checked by the server.
  /// `name` matters only for Apple, which shows it to the app once and never
  /// puts it in the token.
  public func socialSignIn(
    provider: SocialProvider,
    idToken: String,
    name: String? = nil,
    allowDuplicateName: Bool = false
  ) async throws -> MobileSession {
    struct Body: Encodable {
      let provider: SocialProvider
      let idToken: String
      let name: String?
      let allowDuplicateName: Bool
    }
    return try await send(
      "POST",
      "/api/mobile/session/social",
      body: Body(provider: provider, idToken: idToken, name: name, allowDuplicateName: allowDuplicateName),
      authorized: false
    )
  }

  /// Redeem an org key — the web's /join.
  public func joinOrg(key: String) async throws -> ApiOrgRef {
    struct Body: Encodable { let key: String }
    return try await send("POST", "/api/orgs/join", body: Body(key: key))
  }

  /// Delete my account for good. `confirm` must be `AccountDeletion.phrase`;
  /// the server checks it too.
  public func deleteAccount(confirm: String) async throws {
    struct Body: Encodable { let confirm: String }
    let _: Ignored = try await send("DELETE", "/api/me", body: Body(confirm: confirm))
  }

  /// My upcoming seats, soonest first.
  public func myAssignments() async throws -> [ApiMyAssignment] {
    try await send("GET", "/api/assignments")
  }

  public func act(on assignmentId: String, _ action: AssignmentAction, reason: String? = nil) async throws {
    struct Body: Encodable { let action: AssignmentAction; let reason: String? }
    let _: Ignored = try await send(
      "PATCH",
      "/api/assignments/\(assignmentId)",
      body: Body(action: action, reason: reason)
    )
  }

  // MARK: Plumbing

  /// How long a page's load waits for the server before giving up with the
  /// usual "Can't reach" and Try Again. The system's 60 s left a wheel
  /// spinning long enough to look frozen (Dylan 2026-12-22, Admin › Requests).
  public static let readTimeout: TimeInterval = 15
  /// Writes, and reads that wait on Google, keep the system's longer limit:
  /// a slow save mustn't be reported as failed while the server finishes it.
  public static let slowTimeout: TimeInterval = 60
  /// The AI assistant thinks before it answers (the route allows 120 s).
  public static let assistantTimeout: TimeInterval = 120

  /// Pure: the timeout for one request.
  public static func timeout(method: String, path: String) -> TimeInterval {
    if path.hasPrefix("/api/admin/assistant") { return assistantTimeout }
    guard method.uppercased() == "GET" else { return slowTimeout }
    // Import's calendar list and preview read the person's Google Calendar.
    if path.hasPrefix("/api/google-calendar/") { return slowTimeout }
    return readTimeout
  }

  /// Pure: the request a call would send. `public` so Checks can see it.
  public func makeRequest(
    _ method: String,
    _ path: String,
    body: (any Encodable)? = nil,
    authorized: Bool = true,
    orgId: String? = nil
  ) throws -> URLRequest {
    guard let url = URL(string: path, relativeTo: baseURL)?.absoluteURL else {
      throw APIError.network("Bad path: \(path)")
    }
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.timeoutInterval = Self.timeout(method: method, path: path)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try TapWorship.makeEncoder().encode(body)
    }
    // Admin routes name their org in a header (lib/org.ts requireOrgAdmin).
    if let orgId { request.setValue(orgId, forHTTPHeaderField: "x-org-id") }
    if authorized, let token = token() {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    return request
  }

  struct Ignored: Decodable {}
  private struct ServerError: Decodable {
    let error: String?
    let nameConflicts: [ExistingAccount]?
  }

  func send<T: Decodable>(
    _ method: String,
    _ path: String,
    body: (any Encodable)? = nil,
    authorized: Bool = true,
    orgId: String? = nil
  ) async throws -> T {
    if readOnly && !ReadOnly.allows(method: method, path: path) { throw APIError.readOnly }
    let request = try makeRequest(method, path, body: body, authorized: authorized, orgId: orgId)
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await transport(request)
    } catch {
      // A load abandoned on purpose (the page reloaded with a new key, or
      // went away) isn't a failure, and mustn't flash an error.
      if error is CancellationError || (error as? URLError)?.code == .cancelled {
        throw CancellationError()
      }
      throw APIError.network(error.localizedDescription)
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    try Self.check(status: status, data: data, authorized: authorized)
    if T.self == Ignored.self { return Ignored() as! T }
    do {
      return try TapWorship.makeDecoder().decode(T.self, from: data)
    } catch {
      throw APIError.decoding(String(describing: error))
    }
  }

  /// Pure: what a status code means. On sign-in itself a 401 is a wrong
  /// password, not an expired session, so it keeps the server's words.
  public static func check(status: Int, data: Data, authorized: Bool = true) throws {
    if (200..<300).contains(status) { return }
    let parsed = try? JSONDecoder().decode(ServerError.self, from: data)
    let message = parsed?.error
    if status == 401 && authorized { throw APIError.unauthorized }
    if status == 409, let conflicts = parsed?.nameConflicts, !conflicts.isEmpty {
      throw APIError.nameConflicts(conflicts)
    }
    throw APIError.server(status: status, message: message)
  }
}

/// The read-only preview: what a build that mustn't write may still send.
/// Reads, and signing in (which writes nothing but a token on the phone).
/// Every other request is refused in `send` before it reaches the network,
/// so a button the UI forgot to hide still can't change production.
public enum ReadOnly {
  static let signInPaths: Set<String> = ["/api/mobile/session", "/api/mobile/session/social"]

  public static func allows(method: String, path: String) -> Bool {
    let verb = method.uppercased()
    if verb == "GET" || verb == "HEAD" { return true }
    let bare = path.split(separator: "?", maxSplits: 1).first.map(String.init) ?? path
    return verb == "POST" && signInPaths.contains(bare)
  }
}
