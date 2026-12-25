import Foundation
#if canImport(FoundationNetworking)
// Linux keeps URLSession/URLRequest in a separate module; on Apple platforms
// they're part of Foundation and this import doesn't exist.
import FoundationNetworking
#endif
import TapWorshipKit

// The suite, as an executable. See Package.swift for why this isn't XCTest.
// Exits non-zero on the first failure so `swift run Checks` is a real gate.

var failures = 0
var ran = 0

func check(_ what: String, _ condition: @autoclosure () -> Bool) {
  ran += 1
  if !condition() {
    failures += 1
    print("  ✗ \(what)")
  }
}

func section(_ name: String) { print("\n\(name)") }

// ── Decoding ────────────────────────────────────────────────────────────
// Fixtures are hand-written to match what the routes actually emit, INCLUDING
// the fields some endpoints omit: GET /api/sets sends `org` and `songs`, the
// single-set route doesn't, and a decoder that only ever saw the fat payload
// would crash on the thin one.
section("decoding ApiSet")

let fat = """
{
  "id": "set_1",
  "label": "Large Group",
  "startsAt": "2026-10-11T17:00:00.000Z",
  "durationMinutes": 90,
  "notes": null,
  "requiresMD": true,
  "isPrivate": false,
  "mdUserId": "u_2",
  "slotCapacities": { "VOCALS": 3, "KEYS": 1 },
  "groupChatLeadDays": 7,
  "teamId": "t_1",
  "team": { "id": "t_1", "name": "Sunday Team", "roles": [
    { "key": "WORSHIP_LEADER", "label": "Worship Leader", "defaultCount": 1, "adminOnly": false, "order": 0 }
  ] },
  "org": { "id": "o_1", "name": "Grace Chapel" },
  "assignments": [
    { "id": "a_1", "role": "KEYS", "status": "CONFIRMED",
      "user": { "id": "u_2", "name": "Priya Patel", "isMD": true } }
  ],
  "songs": [ { "id": "s_1", "title": "Who Else", "key": "E", "order": 0 } ],
  "spotifyPlaylistUrl": null
}
"""

let thin = """
{
  "id": "set_2", "label": null,
  "startsAt": "2026-10-14T19:00:00.000Z", "durationMinutes": 60,
  "notes": null, "requiresMD": false, "isPrivate": false,
  "mdUserId": null, "slotCapacities": null, "assignments": []
}
"""

let decoder = TapWorship.makeDecoder()

do {
  let set = try decoder.decode(ApiSet.self, from: Data(fat.utf8))
  check("label", set.label == "Large Group")
  check("startsAt parses as UTC", ISO8601DateFormatter().string(from: set.startsAt) == "2026-10-11T17:00:00Z")
  check("endsAt is start + duration", set.endsAt.timeIntervalSince(set.startsAt) == 90 * 60)
  check("capacities", set.slotCapacities?["VOCALS"] == 3)
  check("team catalog", set.team?.roles?.first?.label == "Worship Leader")
  check("assignment status", set.assignments.first?.status == .confirmed)
  check("isMD rides along", set.assignments.first?.user.isMD == true)
  check("song", set.songs?.first?.key == "E")
  // Absent ≠ present-and-null on the wire, but both mean "no value" here.
  check("guestTeamId absent decodes as nil", set.assignments.first?.guestTeamId == nil)
} catch {
  failures += 1
  print("  ✗ fat payload failed to decode: \(error)")
}

do {
  // The thin payload omits org/songs/team/teamId/groupChatLeadStatus entirely.
  let set = try decoder.decode(ApiSet.self, from: Data(thin.utf8))
  check("unlabelled set", set.label == nil)
  check("omitted org", set.org == nil)
  check("omitted songs", set.songs == nil)
  check("omitted team", set.team == nil)
  check("null capacities mean default shape", set.slotCapacities == nil)
  check("empty roster", set.assignments.isEmpty)
} catch {
  failures += 1
  print("  ✗ thin payload failed to decode: \(error)")
}

// Every status the server can send must round-trip; an unknown one is a crash
// waiting to happen on a phone that can't be hot-fixed.
section("AssignmentStatus covers the server enum")
for raw in ["PENDING", "CONFIRMED", "SWAP_REQUESTED", "PENDING_SWAP", "PENDING_APPROVAL"] {
  check("decodes \(raw)", AssignmentStatus(rawValue: raw) != nil)
}

// The bug this harness caught on its first run: the API sends milliseconds,
// and Foundation's stock .iso8601 strategy rejects them. Both spellings have
// to parse, and to the same instant.
section("ISO-8601 with and without milliseconds")
let withMs = TapWorship.parseISO8601("2026-10-11T17:00:00.000Z")
let noMs = TapWorship.parseISO8601("2026-10-11T17:00:00Z")
check("milliseconds parse", withMs != nil)
check("plain parses", noMs != nil)
check("same instant", withMs == noMs)
check("nonsense is rejected, not silently zero", TapWorship.parseISO8601("not a date") == nil)

// ── Sign-in ─────────────────────────────────────────────────────────────
// What POST /api/mobile/session answers (app/api/mobile/session/route.ts).
section("decoding MobileSession")
let sessionJSON = """
{ "token": "eyJ.abc.def", "expiresAt": "2026-12-11T02:00:00.000Z",
  "user": { "id": "u_1", "name": "Bob Baker", "email": null,
            "memberships": [ { "orgId": "o_1", "isAdmin": false } ] } }
"""
do {
  let s = try decoder.decode(MobileSession.self, from: Data(sessionJSON.utf8))
  check("token", s.token == "eyJ.abc.def")
  check("null email", s.user.email == nil)
  check("membership", s.user.memberships.first?.orgId == "o_1")
  check("not expired before expiresAt", !s.isExpired(now: s.expiresAt.addingTimeInterval(-1)))
  check("expired at expiresAt", s.isExpired(now: s.expiresAt))
  check("has an org", !s.user.hasNoOrg)
  // The Keychain stores it as JSON through our own encoder; it must come back.
  let again = try decoder.decode(MobileSession.self, from: TapWorship.makeEncoder().encode(s))
  check("round-trips through the app's encoder", again == s)
} catch {
  failures += 1
  print("  ✗ session failed to decode: \(error)")
}

// ── Requests ────────────────────────────────────────────────────────────
section("APIClient.makeRequest")
let base = URL(string: "https://tapworship.example")!
let signedIn = APIClient(baseURL: base, token: { "tok123" }, transport: { _ in fatalError("no network in Checks") })
let signedOut = APIClient(baseURL: base, token: { nil }, transport: { _ in fatalError("no network in Checks") })
do {
  let get = try signedIn.makeRequest("GET", "/api/assignments")
  check("absolute url", get.url?.absoluteString == "https://tapworship.example/api/assignments")
  check("bearer header", get.value(forHTTPHeaderField: "Authorization") == "Bearer tok123")
  check("GET has no body", get.httpBody == nil)
  let anonymous = try signedOut.makeRequest("GET", "/api/me")
  check("no token, no header", anonymous.value(forHTTPHeaderField: "Authorization") == nil)
  let login = try signedIn.makeRequest("POST", "/api/mobile/session", body: ["username": "bob"], authorized: false)
  check("sign-in never sends an old token", login.value(forHTTPHeaderField: "Authorization") == nil)
  check("json content type", login.value(forHTTPHeaderField: "Content-Type") == "application/json")
} catch {
  failures += 1
  print("  ✗ makeRequest threw: \(error)")
}

section("APIClient.check (status codes)")
func thrown(_ status: Int, _ body: String = "", authorized: Bool = true) -> APIError? {
  do { try APIClient.check(status: status, data: Data(body.utf8), authorized: authorized); return nil }
  catch { return error as? APIError }
}
check("200 passes", thrown(200) == nil)
check("204 passes", thrown(204) == nil)
check("401 signs out", thrown(401, #"{"error":"Unauthorized"}"#) == .unauthorized)
check("401 on sign-in keeps the server's words",
      thrown(401, #"{"error":"That username or password isn't right"}"#, authorized: false)
        == .server(status: 401, message: "That username or password isn't right"))
check("400 keeps the message", thrown(400, #"{"error":"Unknown action"}"#) == .server(status: 400, message: "Unknown action"))
check("500 without json", thrown(500, "<html>") == .server(status: 500, message: nil))
check("a server message is shown as-is", APIError.server(status: 400, message: "Nope").message == "Nope")
check("no message falls back to words", !APIError.server(status: 500, message: nil).message.isEmpty)

// ── My Schedule ─────────────────────────────────────────────────────────────
// GET /api/assignments: the set row WITHOUT a roster, plus `pendingSwap`.
section("My Schedule")
let mineJSON = """
[
  { "id": "a_1", "role": "KEYS", "status": "PENDING", "pendingSwap": null,
    "setId": "set_1", "userId": "u_1",
    "set": { "id": "set_1", "label": "Sunday", "startsAt": "2026-11-15T17:00:00.000Z",
             "durationMinutes": 90, "notes": null, "isPrivate": false,
             "org": { "id": "o_1", "name": "Grace Chapel" } } },
  { "id": "a_2", "role": "VOCALS", "status": "CONFIRMED", "pendingSwap": null,
    "set": { "id": "set_1", "label": "Sunday", "startsAt": "2026-11-15T17:00:00.000Z",
             "durationMinutes": 90, "notes": null, "isPrivate": false,
             "org": { "id": "o_1", "name": "Grace Chapel" } } },
  { "id": "a_3", "role": "SOUND_BOOTH", "status": "PENDING_SWAP",
    "pendingSwap": { "proposalId": "p_1", "isRequester": true },
    "set": { "id": "set_0", "label": null, "startsAt": "2026-11-12T03:00:00Z",
             "durationMinutes": 60, "notes": "Bring a capo" } }
]
"""
do {
  let mine = try decoder.decode([ApiMyAssignment].self, from: Data(mineJSON.utf8))
  check("three seats", mine.count == 3)
  check("pendingSwap", mine[2].pendingSwap?.isRequester == true)
  check("org absent is fine", mine[2].set.org == nil)
  let groups = MySets.grouped(mine)
  check("two sets, one per set", groups.count == 2)
  check("soonest first", groups.first?.set.id == "set_0")
  check("both roles on one set", groups.last?.seats.map(\.role) == ["KEYS", "VOCALS"])
  check("a pending seat flags its set", groups.last?.needsAttention == true)
  check("no pending seat, no flag", groups.first?.needsAttention == false)
} catch {
  failures += 1
  print("  ✗ my assignments failed to decode: \(error)")
}
check("pending: confirm + request cover", MySets.actions(for: .pending) == [.confirm, .requestSwap])
check("confirmed: request cover", MySets.actions(for: .confirmed) == [.requestSwap])
check("asking: cancel cover", MySets.actions(for: .swapRequested) == [.cancelSwap])
check("status words match the web", MySets.statusLabel(.pending) == "Pending confirmation")
check("built-in role label", RoleLabels.label(for: "VOCALS") == "Vox")
check("unknown role is humanized", RoleLabels.label(for: "SOUND_BOOTH") == "Sound Booth")
check("the team's own label wins", RoleLabels.label(for: "KEYS", in: [
  TeamRoleDef(key: "KEYS", label: "Piano", defaultCount: 1, adminOnly: false, order: 0),
]) == "Piano")
check("PATCH body uses the server's action names", AssignmentAction.requestSwap.rawValue == "requestSwap")

// ── Google, Apple, deletion ─────────────────────────────────────────────
section("Google OAuth (PKCE)")
let gid = "123-abc.apps.googleusercontent.com"
check("redirect scheme is the reversed client id", GoogleOAuth.redirectScheme(clientID: gid) == "com.googleusercontent.apps.123-abc")
check("redirect uri", GoogleOAuth.redirectURI(clientID: gid) == "com.googleusercontent.apps.123-abc:/oauthredirect")
let authURL = GoogleOAuth.authorizationURL(clientID: gid, codeChallenge: "chal", state: "st8")
let authItems = URLComponents(url: authURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
func item(_ n: String) -> String? { authItems.first { $0.name == n }?.value }
check("auth url host", authURL.host == "accounts.google.com")
check("S256 challenge", item("code_challenge_method") == "S256" && item("code_challenge") == "chal")
check("asks for openid + email", item("scope") == "openid email profile")
check("carries state", item("state") == "st8")
let cb = URL(string: "com.googleusercontent.apps.123-abc:/oauthredirect?state=st8&code=4/0Ab+x")!
check("reads the code", GoogleOAuth.readCallback(cb, expectedState: "st8") == .code("4/0Ab+x"))
check("wrong state is refused", GoogleOAuth.readCallback(cb, expectedState: "other") == .failed)
check("access_denied is a cancel", GoogleOAuth.readCallback(URL(string: "x:/r?error=access_denied")!, expectedState: "st8") == .cancelled)
let form = String(decoding: GoogleOAuth.tokenRequestBody(clientID: gid, code: "4/0Ab+x", codeVerifier: "v"), as: UTF8.self)
check("token body escapes +", form.contains("code=4/0Ab%2Bx"))
check("token body has the verifier, no secret", form.contains("code_verifier=v") && !form.contains("secret"))
check("base64url drops padding and swaps alphabet", GoogleOAuth.base64URL(Data([0xfb, 0xff])) == "-_8")

section("social sign-in + deletion")
check("409 with nameConflicts is its own error",
      thrown(409, #"{"error":"exists","nameConflicts":[{"name":"Sam R","email":"sam@x.com"}]}"#, authorized: false)
        == .nameConflicts([ExistingAccount(name: "Sam R", email: "sam@x.com")]))
check("a plain 409 stays a server error", thrown(409, #"{"error":"Only admin"}"#) == .server(status: 409, message: "Only admin"))
check("deletion phrase", AccountDeletion.matches(" DELETE ") && !AccountDeletion.matches("delete"))
do {
  let del = try signedIn.makeRequest("DELETE", "/api/me", body: ["confirm": AccountDeletion.phrase])
  check("delete sends the phrase", String(decoding: del.httpBody ?? Data(), as: UTF8.self).contains("DELETE"))
  check("delete is authorized", del.value(forHTTPHeaderField: "Authorization") == "Bearer tok123")
} catch {
  failures += 1
  print("  ✗ delete request threw: \(error)")
}

section("admin: approvals, team")
let approvalsJSON = """
[
  {"kind":"swap","id":"p1","role":"BASS","reason":"Away","createdAt":"2026-11-01T00:00:00.000Z",
   "requester":{"id":"u1","name":"Ana"},"recipient":{"id":"u2","name":"Ben"},
   "receive":{"id":"s1","label":null,"startsAt":"2026-11-22T17:00:00.000Z"},
   "giveUp":{"id":"s2","label":"Youth","startsAt":"2026-11-15T17:00:00.000Z"}},
  {"kind":"cover","id":"a9","role":"KEYS","reason":null,"createdAt":"2026-11-02T00:00:00.000Z",
   "taker":{"id":"u3","name":"Cy"},"originalOwner":null,
   "set":{"id":"s3","label":null,"startsAt":"2026-11-29T17:00:00.000Z"}}
]
"""
do {
  let items = try decoder.decode([ApiApproval].self, from: Data(approvalsJSON.utf8))
  check("decodes both kinds", items.map(\.kind) == ["swap", "cover"])
  check("swap's first date is the earlier set", ISO8601DateFormatter().string(from: items[0].firstDate) == "2026-11-15T17:00:00Z")
  check("swap summary", items[0].summary.hasPrefix("Ana and Ben are trading"))
  check("cover with no owner reads as someone", items[1].summary.hasPrefix("Cy is covering someone on"))
  check("approval id", items[1].id == "a9")
} catch {
  failures += 1
  print("  ✗ approvals threw: \(error)")
}
check("an unknown kind is refused",
      (try? decoder.decode([ApiApproval].self, from: Data(#"[{"kind":"trade","id":"x","role":"BASS"}]"#.utf8))) == nil)

let meJSON = #"{"name":"Dee","email":null,"hasPassword":true,"memberships":[{"orgId":"o2","orgName":"zion","isAdmin":true},{"orgId":"o1","orgName":"Grace","isAdmin":true},{"orgId":"o3","orgName":"Hope","isAdmin":false}]}"#
if let me = try? decoder.decode(ApiMe.self, from: Data(meJSON.utf8)) {
  check("adminOrgs drops non-admin orgs and sorts by name", me.adminOrgs.map(\.orgId) == ["o1", "o2"])
} else {
  failures += 1
  print("  ✗ ApiMe didn't decode")
}

let band = ApiOrgTeam(id: "t1", name: "Band", orgId: "o1", roles: [])
let youth = ApiOrgTeam(id: "t2", name: "Youth", orgId: "o1", roles: [])
let people = [
  ApiAdminUser(id: "u1", name: "José Ruiz", username: "jose", isMD: false, isAdmin: false,
               teams: [ApiMemberTeam(id: "t1", name: "Band", roles: ["BASS"], active: false)]),
  ApiAdminUser(id: "u2", name: "Kim", username: "kimk", isMD: true, isAdmin: true,
               teams: [ApiMemberTeam(id: "t1", name: "Band", roles: ["KEYS"], active: true),
                       ApiMemberTeam(id: "t2", name: "Youth", roles: [], active: true)]),
  ApiAdminUser(id: "u3", name: "Lee", username: "lee", isMD: false, isAdmin: false, teams: []),
]
check("search ignores accents and case", TeamList.filter(people, query: " jose ").map(\.id) == ["u1"])
check("search matches username", TeamList.filter(people, query: "KIMK").map(\.id) == ["u2"])
check("blank search is everyone", TeamList.filter(people, query: "  ").count == 3)
let sections = TeamList.byTeam(people, teams: [band, youth])
check("sections by team, teamless last", sections.map(\.title) == ["Band", "Youth", "On no team"])
check("someone on two teams shows in both", sections[0].members.count == 2 && sections[1].members.map(\.id) == ["u2"])
check("empty teams are dropped", TeamList.byTeam([people[2]], teams: [band]).map(\.title) == ["On no team"])
check("inactive everywhere", people[0].isInactiveEverywhere && !people[1].isInactiveEverywhere && !people[2].isInactiveEverywhere)

do {
  let patch = MemberPatch(teamActive: [.init(teamId: "t1", active: false)])
  let req = try signedIn.makeRequest("PATCH", "/api/admin/users/u1", body: patch, orgId: "o1")
  let body = String(decoding: req.httpBody ?? Data(), as: UTF8.self)
  check("patch sends only what changed", body.contains("teamActive") && !body.contains("isAdmin") && !body.contains("teamIds"))
  check("admin calls name their org", req.value(forHTTPHeaderField: "x-org-id") == "o1")
  let plain = try signedIn.makeRequest("GET", "/api/assignments")
  check("other calls carry no org header", plain.value(forHTTPHeaderField: "x-org-id") == nil)
} catch {
  failures += 1
  print("  ✗ admin request threw: \(error)")
}

// ── Calendar ────────────────────────────────────────────────────────────
section("calendar: days, roster, status")

var la = Calendar(identifier: .gregorian)
la.timeZone = TimeZone(identifier: "America/Los_Angeles")!
la.firstWeekday = 1
var tokyo = Calendar(identifier: .gregorian)
tokyo.timeZone = TimeZone(identifier: "Asia/Tokyo")!

func at(_ iso: String) -> Date { TapWorship.parseISO8601(iso)! }

// 6:30 PM Saturday in LA is already Sunday in Tokyo: the day a set sits on
// is the calendar's, never UTC's.
let lateSaturday = at("2026-11-08T02:30:00.000Z")
check("ymd reads the calendar's zone", SetCalendar.ymd(lateSaturday, calendar: la) == "2026-11-07")
check("the same instant is the next day in Tokyo", SetCalendar.ymd(lateSaturday, calendar: tokyo) == "2026-11-08")
check("ymd round-trips through date(ymd:)", SetCalendar.ymd(SetCalendar.date(ymd: "2026-03-08", calendar: la)!, calendar: la) == "2026-03-08")
check("a malformed day is nil", SetCalendar.date(ymd: "2026-03", calendar: la) == nil)

let november = SetCalendar.date(ymd: "2026-11-17", calendar: la)!
let cells = SetCalendar.monthCells(november, calendar: la)
check("November 2026 starts on a Sunday: no leading blanks", cells.first.flatMap { $0 }.map { SetCalendar.ymd($0, calendar: la) } == "2026-11-01")
check("grid is whole weeks", cells.count == 35 && cells.compactMap { $0 }.count == 30)
let october = SetCalendar.monthCells(SetCalendar.date(ymd: "2026-10-05", calendar: la)!, calendar: la)
check("October 2026 leads with four blanks (starts Thursday)", october.prefix(4).allSatisfy { $0 == nil } && october[4] != nil)
// The fall-back night has 25 hours; a day stepped by 86,400s would repeat.
check("a DST month has every day once", Set(cells.compactMap { $0 }.map { SetCalendar.ymd($0, calendar: la) }).count == 30)
check("sets path", SetCalendar.path(from: cells[0]!, to: cells[29]!, orgId: "o1", calendar: la) == "/api/sets?from=2026-11-01&to=2026-11-30&orgId=o1")

func makeSet(_ json: String) -> ApiSet { try! decoder.decode(ApiSet.self, from: Data(json.utf8)) }

let rosterSet = makeSet("""
{ "id": "s9", "label": "Sunday", "startsAt": "2026-11-08T18:00:00.000Z", "durationMinutes": 90,
  "notes": null, "requiresMD": true, "isPrivate": false, "mdUserId": "u2",
  "slotCapacities": { "VOCALS": 2, "KEYS": 1, "DRUMS": 1, "ACOUSTIC_GUITAR": 1 },
  "teamId": "t1",
  "team": { "id": "t1", "name": "Band", "roles": [
    { "key": "VOCALS", "label": "Singers", "defaultCount": 3, "adminOnly": false, "order": 1 },
    { "key": "KEYS", "label": "Keys", "defaultCount": 1, "adminOnly": false, "order": 0 },
    { "key": "DRUMS", "label": "Drums", "defaultCount": 1, "adminOnly": false, "order": 2 },
    { "key": "ACOUSTIC_GUITAR", "label": "Acoustic", "defaultCount": 1, "adminOnly": false, "order": 3 },
    { "key": "MD", "label": "MD", "defaultCount": 1, "adminOnly": true, "order": 4 }
  ] },
  "assignments": [
    { "id": "a1", "role": "KEYS", "status": "CONFIRMED", "user": { "id": "u2", "name": "Priya" } },
    { "id": "a2", "role": "VOCALS", "status": "PENDING", "user": { "id": "u3", "name": "Sam" } },
    { "id": "a3", "role": "CHOIR", "status": "CONFIRMED", "guestTeamId": "g1", "user": { "id": "u4", "name": "Ana" } },
    { "id": "a4", "role": "TRIANGLE", "status": "CONFIRMED", "user": { "id": "u5", "name": "Lee" } }
  ],
  "guestTeams": [ { "id": "g1", "teamId": "t2",
    "roles": [ { "role": "CHOIR", "allAvailable": true }, { "role": "STRINGS", "count": 2 } ],
    "team": { "id": "t2", "name": "Choir" } } ],
  "practices": [ { "id": "p1", "startsAt": "2026-11-05T03:00:00.000Z", "endsAt": "2026-11-05T04:30:00.000Z" } ]
}
""")
let rows = SetCalendar.roster(rosterSet)
check("roster follows the catalog's order, MD is not a seat", rows.prefix(4).map(\.id) == ["KEYS", "VOCALS", "DRUMS", "ACOUSTIC_GUITAR"])
check("a role wears the team's label", rows[1].label == "Singers")
check("the set's own shape beats the team default", rows[1].open == 1)
check("an empty role still shows its open seat", rows[2].people.isEmpty && rows[2].open == 1)
check("guest roles follow, named for their team", rows[4].guestTeam == "Choir" && rows[4].people.map(\.user.name) == ["Ana"])
check("an unbounded guest seat is never short", rows[4].open == 0)
check("a counted guest seat is", rows[5].id == "g1:STRINGS" && rows[5].open == 2)
check("nobody is dropped: a deleted role's seat still shows", rows.last?.label == "Triangle" && rows.last?.people.count == 1)
check("empty acoustic is never a hole", SetCalendar.openSlots(rosterSet) == 4)
check("open seats make a set understaffed", SetCalendar.status(rosterSet) == .understaffed)
check("practices decode", rosterSet.practices?.first?.endsAt == at("2026-11-05T04:30:00.000Z"))
check("the MD is marked by id", SetCalendar.isMD(rosterSet.assignments[0], on: rosterSet) && !SetCalendar.isMD(rosterSet.assignments[1], on: rosterSet))
check("my seats on a set", SetCalendar.seats(of: "u3", on: rosterSet).map(\.id) == ["a2"] && SetCalendar.seats(of: nil, on: rosterSet).isEmpty)

func fullSet(_ statuses: [String]) -> ApiSet {
  let seats = statuses.enumerated().map { i, s in
    #"{ "id": "a\#(i)", "role": "KEYS", "status": "\#(s)", "user": { "id": "u\#(i)", "name": "P\#(i)" } }"#
  }.joined(separator: ",")
  return makeSet("""
  { "id": "s", "label": null, "startsAt": "2026-11-08T18:00:00.000Z", "durationMinutes": 60, "notes": null,
    "requiresMD": false, "isPrivate": false, "mdUserId": null, "slotCapacities": { "KEYS": \(statuses.count) },
    "team": { "id": "t", "name": "T", "roles": [ { "key": "KEYS", "label": "Keys", "defaultCount": 1, "adminOnly": false, "order": 0 } ] },
    "assignments": [\(seats)] }
  """)
}
check("everyone confirmed", SetCalendar.status(fullSet(["CONFIRMED", "CONFIRMED"])) == .confirmed)
check("one pending", SetCalendar.status(fullSet(["CONFIRMED", "PENDING"])) == .unconfirmed)
check("waiting on an admin is unconfirmed too", SetCalendar.status(fullSet(["PENDING_APPROVAL"])) == .unconfirmed)
check("a cover request outranks everything", SetCalendar.status(fullSet(["SWAP_REQUESTED", "PENDING"])) == .cover)
check("an empty set needs people", SetCalendar.status(fullSet([])) == .understaffed)
check("a set with no team falls back to the built-in shape", SetCalendar.roster(makeSet(thin)).map(\.id).first == "WORSHIP_LEADER")
let grouped = SetCalendar.byDay([rosterSet, fullSet(["CONFIRMED"])], calendar: la)
check("sets group under their local day", grouped["2026-11-08"]?.count == 2 && grouped.count == 1)

// ── Availability ────────────────────────────────────────────────────────
section("availability")

// The server stores a day as ITS midnight: Nov 10 in LA is 08:00Z.
func laDay(_ ymd: String) -> Date { SetCalendar.date(ymd: ymd, calendar: la)! }
let everyTuesday = ApiUnavailability(id: "r1", type: .recurring, dayOfWeek: 2, startMinute: 0, endMinute: 1440)
let tuesdayEvenings = ApiUnavailability(id: "r2", type: .recurring, dayOfWeek: 2, startMinute: 18 * 60, endMinute: 21 * 60,
                                        startDate: laDay("2026-11-01"), endDate: laDay("2026-11-30"), exceptDates: ["2026-11-17"])
let trip = ApiUnavailability(id: "d1", type: .specific, startMinute: 0, endMinute: 1440, startDate: laDay("2026-11-12"), endDate: laDay("2026-11-14"))
let morning = ApiUnavailability(id: "d2", type: .specific, startMinute: 9 * 60, endMinute: 12 * 60, startDate: laDay("2026-11-20"))
let legacy = ApiUnavailability(id: "d3", type: .dateRange, startDate: laDay("2026-12-24"), endDate: laDay("2026-12-26"))

check("an all-day weekly rule blocks its weekday", Availability.level([everyTuesday], on: "2026-11-10", calendar: la) == .full)
check("and no other day", Availability.level([everyTuesday], on: "2026-11-11", calendar: la) == nil)
check("a timed rule is partial", Availability.level([tuesdayEvenings], on: "2026-11-10", calendar: la) == .partial)
check("a freed date is a hole in the rule", Availability.level([tuesdayEvenings], on: "2026-11-17", calendar: la) == nil)
check("a rule stops at its last day", Availability.level([tuesdayEvenings], on: "2026-12-01", calendar: la) == nil)
check("and doesn't start early", Availability.level([tuesdayEvenings], on: "2026-10-27", calendar: la) == nil)
check("full wins over partial", Availability.level([tuesdayEvenings, everyTuesday], on: "2026-11-10", calendar: la) == .full)
check("a range covers its last day", Availability.level([trip], on: "2026-11-14", calendar: la) == .full)
check("but not the day after", Availability.level([trip], on: "2026-11-15", calendar: la) == nil)
check("a morning block is partial", Availability.level([morning], on: "2026-11-20", calendar: la) == .partial)
check("a legacy range is always all day", Availability.level([legacy], on: "2026-12-25", calendar: la) == .full)
// The phone's own zone must not move a day: read in Tokyo, LA's midnight is
// late afternoon, so a range would slide.
check("days are judged on the app's clock, not the phone's", Availability.level([trip], on: "2026-11-11", calendar: la) == nil)
check("repeat marker", Availability.isRepeating([everyTuesday, trip], on: "2026-11-10", calendar: la) && !Availability.isRepeating([everyTuesday, trip], on: "2026-11-12", calendar: la))

let allDay = Availability.allDayBlockedDays([everyTuesday, trip, morning, legacy], calendar: la)
check("only dated all-day blocks are tap-to-clear", allDay == ["2026-11-12", "2026-11-13", "2026-11-14", "2026-12-24", "2026-12-25", "2026-12-26"])
check("a tap blocks a free day", Availability.tapBlocks([trip], on: "2026-11-20", calendar: la))
check("a tap blocks over a weekly repeat", Availability.tapBlocks([everyTuesday], on: "2026-11-10", calendar: la))
check("a tap clears a day blocked by hand", !Availability.tapBlocks([trip], on: "2026-11-13", calendar: la))
let painted = Availability.applyingTap([morning], on: "2026-11-20", block: true, calendar: la)
check("optimistic block reads full at once", Availability.level(painted, on: "2026-11-20", calendar: la) == .full)
let freed = Availability.applyingTap([everyTuesday, morning], on: "2026-11-10", block: false, calendar: la)
check("optimistic free punches the weekly rule", Availability.level(freed, on: "2026-11-10", calendar: la) == nil && Availability.level(freed, on: "2026-11-17", calendar: la) == .full)
check("and leaves other days alone", Availability.level(freed, on: "2026-11-20", calendar: la) == .partial)
check("blocks on a day", Availability.blocks(on: "2026-11-10", in: [everyTuesday, tuesdayEvenings, trip], calendar: la).map(\.id) == ["r1", "r2"])

let older = ApiAvailabilityRequest(id: "q1", startDate: laDay("2026-10-01"), endDate: laDay("2026-10-31"), orgId: "o1", createdAt: at("2026-09-01T00:00:00Z"))
let newer = ApiAvailabilityRequest(id: "q2", name: "Advent", startDate: laDay("2026-11-10"), endDate: laDay("2026-11-20"), orgId: "o1", createdAt: at("2026-11-01T00:00:00Z"))
let otherOrg = ApiAvailabilityRequest(id: "q3", startDate: laDay("2026-11-01"), endDate: laDay("2026-11-30"), orgId: "o2", createdAt: at("2026-10-15T00:00:00Z"))
check("each org's newest request is the active one", Availability.activeRequests([older, otherOrg, newer]).map(\.id) == ["q2", "q3"])
let answers = [ApiAvailabilityResponse(requestId: "q2", completedAt: at("2026-11-02T00:00:00Z")), ApiAvailabilityResponse(requestId: "q3", completedAt: nil, note: "kept")]
let mine = ApiAvailability(entries: [], requests: [older, newer, otherOrg], responses: answers)
check("an un-submitted row still owes", Availability.owed(mine).map(\.id) == ["q3"])
check("an old request is never owed", !Availability.owed(mine).contains { $0.id == "q1" })
let inWindow = Availability.blockedDays([everyTuesday, trip, morning], from: newer.startDate, to: newer.endDate, calendar: la)
check("blocked days inside a request's window", inWindow.map(\.ymd) == ["2026-11-10", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-17", "2026-11-20"])
check("with their levels", inWindow.last?.level == .partial && inWindow.first?.level == .full)

check("a range lists every day", Availability.ymds(from: laDay("2026-11-29"), through: laDay("2026-12-02"), calendar: la) == ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"])
check("a backwards range is empty", Availability.ymds(from: laDay("2026-12-02"), through: laDay("2026-11-29"), calendar: la).isEmpty)
check("range problems", Availability.rangeProblem(from: laDay("2026-12-02"), through: laDay("2026-11-29"), startMinute: 0, endMinute: 1440, calendar: la) != nil
      && Availability.rangeProblem(from: laDay("2026-01-01"), through: laDay("2026-06-01"), startMinute: 0, endMinute: 1440, calendar: la) != nil
      && Availability.rangeProblem(from: laDay("2026-11-29"), through: laDay("2026-11-29"), startMinute: 0, endMinute: 1440, calendar: la) == nil)
let runs = Availability.runs(inWindow, calendar: la)
check("back-to-back days fold into runs", runs.map(\.days) == [1, 3, 1, 1] && runs[1].level == .full)
check("a different level starts a new run", Availability.runs(inWindow, calendar: la).last?.level == .partial)
check("day details put all-day first", Availability.dayDetails([tuesdayEvenings, everyTuesday], on: "2026-11-10", calendar: la).map(\.id) == ["r1", "r2"])
check("times read like the web's", Availability.timeLabel(18 * 60, twentyFourHour: false) == "6 PM" && Availability.timeLabel(9 * 60 + 30, twentyFourHour: false) == "9:30 AM" && Availability.timeLabel(0, twentyFourHour: false) == "12 AM" && Availability.timeLabel(12 * 60, twentyFourHour: false) == "12 PM")
check("times follow a 24-hour phone", Availability.timeLabel(18 * 60, twentyFourHour: true) == "18:00" && Availability.timeLabel(9 * 60 + 30, twentyFourHour: true) == "09:30" && Availability.timeLabel(24 * 60, twentyFourHour: true) == "00:00")
check("window words", Availability.windowLabel(everyTuesday) == "All day" && Availability.windowLabel(tuesdayEvenings) == "\(Availability.timeLabel(18 * 60)) – \(Availability.timeLabel(21 * 60))")
check("weekly rules sort by day then time", Availability.weeklyRules([tuesdayEvenings, trip, everyTuesday]).map(\.id) == ["r1", "r2"])
check("weekly title", Availability.weeklyTitle(everyTuesday) == "Every Tuesday")
check("timed blocks list only part-day, upcoming ones", Availability.timedBlocks([trip, morning, everyTuesday], now: laDay("2026-11-18"), calendar: la).map(\.id) == ["d2"]
      && Availability.timedBlocks([morning], now: laDay("2026-11-21"), calendar: la).isEmpty)
check("a weekly block needs a day", Availability.weeklyProblem(days: [], startMinute: 0, endMinute: 1440) != nil)
check("and an end after its start", Availability.weeklyProblem(days: [2], startMinute: 600, endMinute: 600) != nil && Availability.weeklyProblem(days: [2], startMinute: 0, endMinute: 1440) == nil)

do {
  let wire = """
  { "entries": [
      { "id": "e1", "userId": "u1", "type": "RECURRING", "dayOfWeek": 2, "startMinute": 1080, "endMinute": 1260,
        "startDate": null, "endDate": "2026-12-01T08:00:00.000Z", "exceptDates": ["2026-11-17"],
        "requestId": null, "fromGoogle": false, "note": null, "createdAt": "2026-10-01T00:00:00.000Z" },
      { "id": "e2", "type": "SPECIFIC", "dayOfWeek": null, "startMinute": 0, "endMinute": 1440,
        "startDate": "2026-11-12T08:00:00.000Z", "endDate": null, "exceptDates": [], "requestId": "q2", "fromGoogle": true, "note": null } ],
    "requests": [ { "id": "q2", "name": null, "startDate": "2026-11-10T08:00:00.000Z", "endDate": "2026-11-20T08:00:00.000Z",
                    "orgId": "o1", "createdAt": "2026-11-01T00:00:00.000Z", "org": { "id": "o1", "name": "Grace Chapel" } } ],
    "responses": [ { "requestId": "q2", "completedAt": null, "edited": false, "note": null } ],
    "googleImport": true }
  """
  let got = try decoder.decode(ApiAvailability.self, from: Data(wire.utf8))
  check("availability decodes", got.entries.count == 2 && got.requests.first?.org?.name == "Grace Chapel")
  check("the server's midnight is the right LA day", Availability.level(got.entries, on: "2026-11-12", calendar: la) == .full)
  check("a rule's last day counts", Availability.level(got.entries, on: "2026-12-01", calendar: la) == .partial)

  let paint = try signedIn.makeRequest("POST", "/api/availability/block-days", body: ["start": "2026-11-12", "end": "2026-11-12"])
  check("writes carry the bearer", paint.value(forHTTPHeaderField: "Authorization") == "Bearer tok123")
  let weekly = try TapWorship.makeEncoder().encode([WeeklyBlockInput(dayOfWeek: 2, startMinute: 0, endMinute: 1440)])
  let weeklyText = String(decoding: weekly, as: UTF8.self)
  check("an open-ended weekly block sends no dates", !weeklyText.contains("startDate") && !weeklyText.contains("endDate"))
} catch {
  failures += 1
  print("  ✗ availability threw: \(error)")
}

// ── Swaps ───────────────────────────────────────────────────────────────
section("covers and swaps")

do {
  let coversWire = """
  [ { "id": "a7", "role": "BASS", "status": "SWAP_REQUESTED", "reason": "Out of town", "swapReason": "Out of town",
      "userId": "u9", "setId": "s3",
      "set": { "id": "s3", "label": "Sunday", "startsAt": "2026-11-22T18:00:00.000Z", "durationMinutes": 90,
               "notes": null, "isPrivate": false, "teamId": "t1", "org": { "id": "o1", "name": "Grace Chapel" } },
      "user": { "id": "u9", "name": "Marcus Bell" } } ]
  """
  let covers = try decoder.decode([ApiOpenCover].self, from: Data(coversWire.utf8))
  check("open cover decodes", covers.first?.user.name == "Marcus Bell" && covers.first?.reason == "Out of town" && covers.first?.set.org?.name == "Grace Chapel")

  let incomingWire = """
  [ { "id": "p1", "role": "KEYS", "requestedBy": { "id": "u2", "name": "Priya" }, "reason": null,
      "giveUp": { "id": "s1", "label": "Sunday", "startsAt": "2026-11-22T18:00:00.000Z", "org": { "id": "o1", "name": "Grace" } },
      "receive": { "id": "s2", "label": null, "startsAt": "2026-11-29T18:00:00.000Z", "org": { "id": "o1", "name": "Grace" } } } ]
  """
  let incoming = try decoder.decode([ApiSwapProposal].self, from: Data(incomingWire.utf8))
  check("incoming swap decodes", incoming.first?.requestedBy.name == "Priya" && incoming.first?.receive.label == nil)
  check("waiting count", Swaps.waitingCount(covers: covers, proposals: incoming) == 2)

  let pageWire = """
  { "items": [ { "toAssignmentId": "b1", "role": "KEYS", "status": "CONFIRMED",
      "counterparty": { "id": "u2", "name": "Priya" },
      "set": { "id": "s2", "label": "Sunday", "startsAt": "2026-11-29T18:00:00.000Z", "durationMinutes": 90, "team": { "id": "t1", "name": "Band" } },
      "youAvailable": true, "theyAvailable": false, "theyInactive": false,
      "theyAlsoOnYourSet": [], "youAlsoOnTheirSet": ["VOCALS"] } ], "hasMore": true }
  """
  let page = try decoder.decode(SwapCandidatePage.self, from: Data(pageWire.utf8))
  let warned = Swaps.warnings(for: page.items[0])
  check("candidates decode", page.hasMore && page.items.count == 1)
  check("a seat already held is the red warning, and comes first", warned.first?.severity == .fact && warned.first?.text == "You're already on that set (Vox)")
  check("availability is the amber one", warned.last?.severity == .intention && warned.count == 2)
} catch {
  failures += 1
  print("  ✗ swaps threw: \(error)")
}

func candidate(_ id: String, _ iso: String, youFree: Bool = true, double: [RoleKey] = [], inactive: Bool = false) -> ApiSwapCandidate {
  ApiSwapCandidate(toAssignmentId: id, role: "KEYS", counterparty: ApiUserRef(id: "u", name: "Kim"),
                   set: SwapCandidateSet(id: "s\(id)", startsAt: at(iso), durationMinutes: 60),
                   youAvailable: youFree, theyInactive: inactive, theyAlsoOnYourSet: double)
}
let pool = [
  candidate("double", "2026-11-01T18:00:00Z", double: ["BASS"]),
  candidate("busy", "2026-11-02T18:00:00Z", youFree: false),
  candidate("late", "2026-11-20T18:00:00Z"),
  candidate("soon", "2026-11-05T18:00:00Z", inactive: true),
]
check("clean trades first, then amber, then red", Swaps.ranked(pool).map(\.id) == ["soon", "late", "busy", "double"])
check("a clean trade has no warnings", Swaps.warnings(for: pool[2]).isEmpty)
check("inactive is a note, not a warning colour", Swaps.warnings(for: pool[3]).map(\.severity) == [.note])
check("their double shift names them", Swaps.warnings(for: pool[0]).first?.text == "Kim is already on your set (Bass)")
check("a seat mid-handoff offers no buttons", MySets.actions(for: .pendingSwap).isEmpty && MySets.actions(for: .pendingApproval).isEmpty)
check("only a settled seat can be traded", MySets.canProposeSwap(.confirmed) && MySets.canProposeSwap(.pending) && !MySets.canProposeSwap(.swapRequested) && !MySets.canProposeSwap(.pendingSwap))
check("candidates path", Swaps.candidatesPath(assignmentId: "a1", skip: 20) == "/api/swaps/candidates?assignmentId=a1&skip=20&take=20")
check("a blank note is no note", Swaps.cleanNote("  \n ") == nil && Swaps.cleanNote(" hi ") == "hi")
check("a note is capped like the server's", Swaps.cleanNote(String(repeating: "x", count: 600))?.count == 500)

// ── Dev server ──────────────────────────────────────────────────────────
section("debug builds: which servers")

check("the local dev server", DevServer.url("http://localhost:3000")?.absoluteString == "http://localhost:3000")
check("this Mac by address, and a LAN address", DevServer.url("http://127.0.0.1:3000") != nil && DevServer.url("http://192.168.68.94:3000") != nil)
check("a .local name", DevServer.url("http://macbook.local:3000") != nil)
check("https anywhere", DevServer.url(" https://staging.example.com ")?.host == "staging.example.com")
check("never plain http to the internet", DevServer.url("http://tapworship.com") == nil && DevServer.url("http://8.8.8.8") == nil)
check("172.16–31 is private, 172.32 is not", DevServer.url("http://172.20.1.1") != nil && DevServer.url("http://172.32.1.1") == nil)
check("blank or unset stays on production", DevServer.url("") == nil && DevServer.url(nil) == nil && DevServer.url("   ") == nil)
check("not a URL", DevServer.url("localhost:3000") == nil && DevServer.url("ftp://localhost") == nil)
check("client id", DevServer.clientID(" 123-abc.apps.googleusercontent.com ") == "123-abc.apps.googleusercontent.com")
check("an unfilled build setting is no client id", DevServer.clientID("$(GOOGLE_IOS_CLIENT_ID)") == nil && DevServer.clientID("") == nil)

section("set page extras")
do {
  let api = APIClient(baseURL: URL(string: "https://tapworship.com")!, token: { "t" })
  let note = try api.makeRequest("PATCH", "/api/sets/s1", body: ["notes": "Bring cables"])
  check("a note is a PATCH of the set's notes", note.httpMethod == "PATCH" && note.url?.path == "/api/sets/s1"
    && String(data: note.httpBody ?? Data(), encoding: .utf8)?.contains("Bring cables") == true)
  check("blank note isn't sent", SetNotes.ready("  \n ") == nil && SetNotes.ready(" hi ") == "hi")
  let setJSON = #"{"id":"s1","label":null,"startsAt":"2026-11-01T17:00:00.000Z","durationMinutes":90,"notes":null,"requiresMD":false,"isPrivate":false,"mdUserId":null,"slotCapacities":null,"groupChatLeadDays":null,"teamId":null,"team":null,"org":null,"assignments":[{"id":"a1","role":"WORSHIP_LEADER","status":"PENDING","user":{"id":"u1","name":"Paul"},"guestTeamId":null,"pendingFromUser":null}],"songs":[],"spotifyPlaylistUrl":null,"practices":[],"guestTeams":[]}"#
  let set = try TapWorship.makeDecoder().decode(ApiSet.self, from: Data(setJSON.utf8))
  check("the worship leader may post", SetNotes.canPost(on: set, userId: "u1", isOrgAdmin: false))
  check("someone else may not, an admin may", !SetNotes.canPost(on: set, userId: "u2", isOrgAdmin: false) && SetNotes.canPost(on: set, userId: "u2", isOrgAdmin: true))
  let avail = try TapWorship.makeDecoder().decode(PracticeAvailability.self, from: Data(#"{"people":[{"userId":"b","name":"Zed","roles":["BASS"],"free":true,"blockedBy":[]},{"userId":"a","name":"Amy","roles":["KEYS"],"free":false,"blockedBy":[{"type":"RECURRING"}]},{"userId":"c","name":"Bo","roles":[],"free":true,"blockedBy":[]}]}"#.utf8))
  check("practice: free first, then by name", avail.sorted.map(\.name) == ["Bo", "Zed", "Amy"])
  let log = try TapWorship.makeDecoder().decode([ApiSetHistoryEvent].self, from: Data(#"[{"id":"h1","type":"NOTES_CHANGED","role":null,"detail":"added a note","createdAt":"2026-11-02T10:00:00.000Z","actor":{"id":"u1","name":"Paul"},"targetUser":null,"previousUser":null}]"#.utf8))
  check("note text from a log line", SetNotes.text(fromDetail: #"added a note: "Bring "the" cables""#) == #"Bring "the" cables"#
    && SetNotes.text(fromDetail: "cleared the notes") == "cleared the notes")
  check("note log decodes", log.first?.actor?.name == "Paul" && log.first?.detail == "added a note")
} catch {
  failures += 1
  print("  ✗ set page extras threw: \(error)")
}

section("profile")
do {
  let meJSON = #"{"username":"bob","name":"Bob Baker","email":"bob@example.com","dailyDigest":true,"calendarInvites":true,"calendarInviteEmails":false,"calendarInviteEmail":null,"hasPassword":true,"memberships":[{"orgId":"o1","orgName":"Sunday Church","isAdmin":false,"slackUserId":null,"orgSlackConnected":false}],"teams":[{"id":"t1","name":"Sunday Team","orgId":"o1","roles":["DRUMS","WORSHIP_LEADER","GONE"],"catalog":[{"key":"WORSHIP_LEADER","label":"Worship Leader","defaultCount":1,"adminOnly":false,"order":0},{"key":"DRUMS","label":"Drums","defaultCount":1,"adminOnly":false,"order":3}],"active":false}]}"#
  let me = try TapWorship.makeDecoder().decode(ApiProfile.self, from: Data(meJSON.utf8))
  check("/api/me decodes", me.name == "Bob Baker" && me.hasPassword && me.teams.first?.active == false)
  check("my roles in the team's order, a deleted one still named", me.teams[0].roleLabels.prefix(2) == ["Worship Leader", "Drums"] && me.teams[0].roleLabels.count == 3)
  check("invites go to the email unless overridden", me.inviteAddress == "bob@example.com")
  check("team's org by name", me.orgName(for: me.teams[0]) == "Sunday Church")
  var update = ProfileUpdate(keeping: me)
  update.dailyDigest = false
  let body = String(data: try TapWorship.makeEncoder().encode(update), encoding: .utf8) ?? ""
  check("a switch save keeps name and email, sends only that switch",
        body.contains("\"name\":\"Bob Baker\"") && body.contains("bob@example.com") && body.contains("\"dailyDigest\":false") && !body.contains("calendarInvites") && !body.contains("password"))
  var noEmail = update; noEmail.email = nil
  let nullBody = String(data: try TapWorship.makeEncoder().encode(noEmail), encoding: .utf8) ?? ""
  check("no email is sent as null, not left out", nullBody.contains("\"email\":null"))
  check("password rules", ProfileRules.passwordProblem("short", confirm: "short") != nil
        && ProfileRules.passwordProblem("longenough", confirm: "different") != nil
        && ProfileRules.passwordProblem("longenough", confirm: "longenough") == nil)
  check("blank name refused, blank email is none", ProfileRules.cleanName("  ") == nil && ProfileRules.cleanEmail(" ") == nil && ProfileRules.cleanName(" Bob ") == "Bob")
} catch {
  failures += 1
  print("  ✗ profile threw: \(error)")
}

section("set editing")
do {
  let setJSON = #"{"id":"s1","label":"Sunday","startsAt":"2026-11-01T17:00:00.000Z","durationMinutes":90,"notes":null,"requiresMD":false,"isPrivate":false,"mdUserId":null,"slotCapacities":null,"groupChatLeadDays":null,"teamId":"t1","team":null,"org":null,"assignments":[{"id":"a1","role":"BASS","status":"PENDING","user":{"id":"u1","name":"Dave"},"guestTeamId":null,"pendingFromUser":null},{"id":"a2","role":"KEYS","status":"CONFIRMED","user":{"id":"u2","name":"Ivy"},"guestTeamId":null,"pendingFromUser":null}],"songs":[{"id":"x2","title":"Second","key":"G","order":1},{"id":"x1","title":"First","key":null,"order":0}],"spotifyPlaylistUrl":null,"practices":[],"guestTeams":[]}"#
  let set = try TapWorship.makeDecoder().decode(ApiSet.self, from: Data(setJSON.utf8))
  check("anyone on the set may edit its setlist", Setlist.canEdit(set, userId: "u1", isOrgAdmin: false) && !Setlist.canEdit(set, userId: "zz", isOrgAdmin: false))
  let drafts = Setlist.drafts(from: set.songs)
  check("setlist opens in its saved order", drafts.map(\.title) == ["First", "Second"])
  check("an untouched setlist isn't a change", !Setlist.changed(drafts, from: set.songs))
  var edited = drafts + [Setlist.Draft(title: "   ", key: nil), Setlist.Draft(title: " Third ", key: "H#")]
  edited.swapAt(0, 1)
  check("blank songs dropped, titles trimmed, bad keys cleared", Setlist.body(edited) == [.init(title: "Second", key: "G"), .init(title: "First", key: nil), .init(title: "Third", key: nil)])
  check("a reorder is a change", Setlist.changed(edited, from: set.songs))

  var seats = RosterEditing.seats(of: set)
  check("no edit, no diff", RosterEditing.diff(original: set, edited: seats).isEmpty)
  seats.removeAll { $0.assignmentId == "a2" }
  seats[0].userId = "u9"; seats[0].name = "Zed"
  seats.append(SeatDraft(assignmentId: nil, role: "DRUMS", userId: "u3", name: "Ruth", guestTeamId: nil))
  let diff = RosterEditing.diff(original: set, edited: seats)
  check("diff: removed, reassigned, added", diff.removed == ["a2"] && diff.reassigned == [.init(id: "a1", userId: "u9")] && diff.added == [.init(role: "DRUMS", userId: "u3", guestTeamId: nil)])
  check("diff summary", RosterEditing.summary(diff) == "1 added, 1 changed, 1 removed")

  let users = [
    ApiAdminUser(id: "u1", name: "Dave", username: "dave", isMD: false, isAdmin: false, teams: [.init(id: "t1", name: "Sunday", roles: ["BASS"], active: true)]),
    ApiAdminUser(id: "u4", name: "Abe", username: "abe", isMD: false, isAdmin: false, teams: [.init(id: "t1", name: "Sunday", roles: ["BASS"], active: false)]),
    ApiAdminUser(id: "u5", name: "Bea", username: "bea", isMD: false, isAdmin: false, teams: [.init(id: "t2", name: "Youth", roles: ["BASS"], active: true)]),
    ApiAdminUser(id: "u6", name: "Cy", username: "cy", isMD: false, isAdmin: false, teams: [.init(id: "t1", name: "Sunday", roles: ["BASS"], active: true)]),
  ]
  let options = RosterEditing.candidates(users: users, role: "BASS", teamId: "t1", taken: ["u1"])
  check("candidates: this team's players, not already seated, paused last", options.map(\.name) == ["Cy", "Abe"] && options.last?.inactive == true)
  check("a set with no team draws on every team", RosterEditing.candidates(users: users, role: "BASS", teamId: nil, taken: []).count == 4)

  let start = Date(timeIntervalSince1970: 1_800_000_000)
  check("a new set's duration comes from its end", NewSet(label: "  ", startsAt: start, endsAt: start.addingTimeInterval(5400), teamId: "t1").durationMinutes == 90)
  check("a blank label is none, a backwards set is refused", NewSet(label: " ", startsAt: start, endsAt: start, teamId: "t1").label == nil && NewSet(label: nil, startsAt: start, endsAt: start, teamId: "t1").problem != nil)
  check("practice must end after it starts", PracticeRules.problem(start: start, end: start) != nil && PracticeRules.problem(start: start, end: start.addingTimeInterval(60)) == nil)
  let body = String(data: try TapWorship.makeEncoder().encode(NewSet(label: "Easter", startsAt: start, endsAt: start.addingTimeInterval(3600), teamId: "t1")), encoding: .utf8) ?? ""
  check("a new set's start is sent as an ISO date", body.contains("\"startsAt\":\"2027-01-15T08:00:00"))
} catch {
  failures += 1
  print("  ✗ set editing threw: \(error)")
}

section("read-only preview")
check("reads pass", ReadOnly.allows(method: "GET", path: "/api/sets?from=x") && ReadOnly.allows(method: "get", path: "/api/me"))
check("signing in passes", ReadOnly.allows(method: "POST", path: "/api/mobile/session") && ReadOnly.allows(method: "POST", path: "/api/mobile/session/social"))
check("every write is refused", !ReadOnly.allows(method: "PATCH", path: "/api/assignments/a1") && !ReadOnly.allows(method: "DELETE", path: "/api/me")
      && !ReadOnly.allows(method: "PUT", path: "/api/me") && !ReadOnly.allows(method: "POST", path: "/api/orgs/join")
      && !ReadOnly.allows(method: "POST", path: "/api/mobile/session/other"))
do {
  final class Box: @unchecked Sendable { var hits = 0 }
  let box = Box()
  let api = APIClient(baseURL: URL(string: "https://tapworship.com")!, readOnly: true, token: { "t" }) { request in
    box.hits += 1
    return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }
  let semaphore = DispatchSemaphore(value: 0)
  final class Result: @unchecked Sendable { var error: APIError? }
  let result = Result()
  Task {
    do { try await api.deleteAccount(confirm: "DELETE") } catch let e as APIError { result.error = e } catch {}
    semaphore.signal()
  }
  semaphore.wait()
  check("a refused write never reaches the network", result.error == .readOnly && box.hits == 0)
}

section("badges")
do {
  let json = #"{"swapCount":2,"availability":{"items":[{"request":{"id":"r1"},"needsResponse":true},{"request":{"id":"r2"},"needsResponse":false}],"needsResponse":true},"needsRoles":false,"teamless":[],"approvalCount":3}"#
  let n = try TapWorship.makeDecoder().decode(ApiNotifications.self, from: Data(json.utf8))
  check("badges decode", n.swapCount == 2 && n.approvalCount == 3 && !n.needsRoles)
  check("availability badge counts requests still owed", n.availabilityOwed == 1)
  let api = APIClient(baseURL: URL(string: "https://tapworship.com")!, token: { "t" })
  let badgeRequest = try api.makeRequest("GET", "/api/notifications?orgId=o1")
  check("badge request names the admin org", badgeRequest.url?.query == "orgId=o1")
} catch {
  failures += 1
  print("  ✗ badges threw: \(error)")
}

section("sign up")
do {
  var form = SignUpForm(firstName: " Ann ", lastName: "Lee", email: " Ann@Example.COM ", password: "longenough", orgKey: " key ")
  check("a complete form passes", form.problem(confirm: "longenough") == nil)
  check("cleaned like the server", form.cleaned.email == "ann@example.com" && form.cleaned.firstName == "Ann" && form.cleaned.orgKey == "key")
  check("passwords must match", form.problem(confirm: "different") != nil)
  form.orgKey = "  "
  check("the org key is required in the app", form.problem(confirm: "longenough") != nil)
  check("email shape", SignUpForm.looksLikeEmail("a@b.co") && !SignUpForm.looksLikeEmail("a@b") && !SignUpForm.looksLikeEmail("a b@c.d") && !SignUpForm.looksLikeEmail("@b.co"))
  let body = String(data: try TapWorship.makeEncoder().encode(SignUpForm(firstName: "A", lastName: "B", email: "a@b.co", password: "x", orgKey: "k")), encoding: .utf8) ?? ""
  check("sign-up body has the server's field names", body.contains("\"firstName\"") && body.contains("\"orgKey\"") && body.contains("\"allowDuplicateName\":false"))
  check("signing up is refused in the read-only preview", !ReadOnly.allows(method: "POST", path: "/api/signup"))
} catch {
  failures += 1
  print("  ✗ sign up threw: \(error)")
}

do {
  let wire = #"[{"id":"u1","name":"Jo","username":"jo@example.com","isMD":false,"isAdmin":false,"teams":[],"signInWith":"google"},{"id":"u2","name":"Al","username":"al","isMD":false,"isAdmin":true,"teams":[],"signInWith":null}]"#
  let people = try TapWorship.makeDecoder().decode([ApiAdminUser].self, from: Data(wire.utf8))
  check("members carry how they sign in", people[0].signInWith == "google" && people[1].signInWith == nil)
} catch { check("members carry how they sign in", false) }

// Group chat lists stack
do {
  let a = ApiAdminUser(id: "a", name: "Ana", username: "ana", isMD: false, isAdmin: false, teams: [], alwaysInGroupChats: true)
  let b = ApiAdminUser(id: "b", name: "Ben", username: "ben", isMD: false, isAdmin: false, teams: [], alwaysInGroupChats: false)
  let c = ApiAdminUser(id: "c", name: "Cal", username: "cal", isMD: false, isAdmin: false, teams: [])
  let users = [c, b, a]
  let t = ApiSetTemplate(id: "t", label: "Sunday", dayOfWeek: 0, startMinute: 540, durationMinutes: 90, team: nil, chatMemberIds: ["b", "a", "gone"])
  let old = ApiSetTemplate(id: "o", label: "Old", dayOfWeek: 3, startMinute: 1140, durationMinutes: 60, team: nil, chatMemberIds: nil)
  check("every chat = the org-wide flag only", GroupChats.everyChat(users).map(\.id) == ["a"])
  check("own list by name, unknown ids dropped", GroupChats.own(t, users).map(\.id) == ["a", "b"])
  check("inherited skips people the set lists itself", GroupChats.inherited(t, users).isEmpty)
  check("absent chatMemberIds reads as none", GroupChats.own(old, users).isEmpty && GroupChats.inherited(old, users).map(\.id) == ["a"])
  check("candidates hide the already-added", GroupChats.candidates(users, excluding: ["a", "b"], query: "").map(\.id) == ["c"])
  check("adding keeps one copy", GroupChats.adding("a", to: ["a"]) == ["a"] && GroupChats.adding("c", to: ["a"]) == ["a", "c"])
  check("removing", GroupChats.removing("a", from: ["a", "c"]) == ["c"])
  check("when", GroupChats.when(old) == "Wednesday · \(Availability.timeLabel(19 * 60))")
  let json = #"{"id":"u","name":"U","username":"u","isMD":false,"isAdmin":false,"teams":[]}"#
  let decoded = try? TapWorship.makeDecoder().decode(ApiAdminUser.self, from: Data(json.utf8))
  check("older server: no alwaysInGroupChats = not in every chat", decoded?.inEveryChat == false)
}

// Weekly set time form
do {
  let p = { (d: Int, s: Int, e: Int) in TemplatePractice(dayOfWeek: d, startMinute: s, endMinute: e) }
  if case .success(let list) = TemplatePractices.validate([p(0, 600, 660), p(3, 1140, 1260), p(3, 1140, 1200)]) {
    check("practices: duplicate dropped, Mon–Sun order", list.map(\.dayOfWeek) == [3, 0] && list.count == 2)
  } else { check("practices valid", false) }
  check("practice ending before it starts", TemplatePractices.validate([p(1, 600, 600)]) == .failure(.init("A practice has to end after it starts.")))
  check("practice too short", TemplatePractices.validate([p(1, 600, 610)]) == .failure(.init("A practice has to run at least 15 minutes.")))
  check("practice too long", TemplatePractices.validate([p(1, 0, 800)]) == .failure(.init("A practice can't run longer than 12 hours.")))

  let shape: SlotCapacityMap = ["KEYS": 2]
  let t = ApiSetTemplate(id: "t", label: "Sunday", dayOfWeek: 0, startMinute: 1380, durationMinutes: 90,
                         team: .init(id: "band", name: "Band"), chatMemberIds: ["u1"], requiresMD: true,
                         groupChatLeadDays: 3, slotCapacities: shape, practices: [p(3, 1140, 1260)])
  var draft = TemplateDraft(t)
  check("draft: end wraps past midnight", draft.endMinute == 30 && draft.durationMinutes == 90)
  let body = draft.body(batch: false)
  check("edit keeps the team shape and sends everything", body?.slotCapacities == shape && body?.dayOfWeek == 0
        && body?.daysOfWeek == nil && body?.groupChatLeadDays == 3 && body?.requiresMD == true
        && body?.chatMemberIds == ["u1"] && body?.practices.count == 1)
  draft.teamId = "choir"
  check("changing team drops the custom shape", draft.body(batch: false)?.slotCapacities == nil)
  draft.leadDays = "0"
  check("lead days 0 = off", draft.groupChatLeadDays == nil)
  draft.leadDays = "900"
  check("lead days capped", draft.groupChatLeadDays == 365)
  draft.label = "  "
  check("blank name refused", draft.problem == "Give it a name." && draft.body(batch: false) == nil)
  var fresh = TemplateDraft.new(teams: ["band"])
  fresh.label = "Youth"
  fresh.days = [5, 0]
  check("new: batch sends every day, sorted", fresh.body(batch: true)?.daysOfWeek == [0, 5] && fresh.body(batch: true)?.dayOfWeek == nil)
  fresh.endMinute = fresh.startMinute
  check("same start and end refused", fresh.problem != nil)
}

// Team list rows
do {
  let band = ApiMemberTeam(id: "t1", name: "Band", roles: ["KEYS", "VOCALS"], active: true)
  let choir = ApiMemberTeam(id: "t2", name: "Choir", roles: ["VOCALS", "CHOIR"], active: true)
  let joon = ApiAdminUser(id: "u1", name: "Joon ahn", username: "joon", isMD: false, isAdmin: false, teams: [band, choir])
  let solo = ApiAdminUser(id: "u2", name: "Al", username: "al", isMD: false, isAdmin: false, teams: [])
  check("team list: All lists each person once", TeamList.members([joon, solo], teamID: nil).map(\.id) == ["u1", "u2"])
  check("team list: a team chip lists its members only", TeamList.members([joon, solo], teamID: "t2").map(\.id) == ["u1"])
  check("team list: All shows every role once", TeamList.roles(of: joon, teamID: nil) == ["KEYS", "VOCALS", "CHOIR"])
  check("team list: a team shows that team's roles", TeamList.roles(of: joon, teamID: "t2") == ["VOCALS", "CHOIR"])
  check("team list: initials", TeamList.initials("Joon ahn") == "JA" && TeamList.initials("Al") == "A")
}

// Week view
do {
  let evening = ApiUnavailability(id: "w1", type: .specific, startMinute: 18 * 60, endMinute: 21 * 60, startDate: laDay("2026-11-24"))
  let overlap = ApiUnavailability(id: "w2", type: .specific, startMinute: 19 * 60, endMinute: 20 * 60, startDate: laDay("2026-11-24"))
  let later = ApiUnavailability(id: "w3", type: .specific, startMinute: 21 * 60, endMinute: 22 * 60, startDate: laDay("2026-11-24"))
  let blocks = WeekView.dayBlocks([evening, overlap, later], on: "2026-11-24", calendar: la)
  check("week: overlapping blocks of one kind join into one", blocks.count == 1 && blocks[0].startMinute == 18 * 60 && blocks[0].endMinute == 22 * 60 && blocks[0].lanes == 1)
  let g1 = ApiUnavailability(id: "g1", type: .specific, startMinute: 600, endMinute: 720, startDate: laDay("2026-11-24"), fromGoogle: true)
  let g2 = ApiUnavailability(id: "g2", type: .specific, startMinute: 700, endMinute: 800, startDate: laDay("2026-11-24"), fromGoogle: true)
  let imported = WeekView.dayBlocks([g1, g2], on: "2026-11-24", calendar: la)
  check("week: overlapping imports merge", imported.count == 1 && imported[0].endMinute == 800 && imported[0].kind == .google)
  // everyTuesday is all day: it hides the imports, and by hand beats it.
  let stacked = WeekView.dayBlocks([g1, everyTuesday, evening], on: "2026-11-24", calendar: la)
  check("week: by hand beats weekly beats Google, one block per moment",
        stacked.map(\.kind) == [.recurring, .specific, .recurring]
          && stacked[1].startMinute == 18 * 60 && stacked[1].endMinute == 21 * 60
          && !stacked.contains { $0.kind == .google })
  let morningRule = ApiUnavailability(id: "r1", type: .recurring, dayOfWeek: 2, startMinute: 6 * 60, endMinute: 17 * 60)
  let lateImport = ApiUnavailability(id: "g3", type: .specific, startMinute: 16 * 60, endMinute: 22 * 60, startDate: laDay("2026-11-24"), fromGoogle: true)
  let trimmed = WeekView.dayBlocks([morningRule, lateImport], on: "2026-11-24", calendar: la)
  check("week: a lower kind keeps what nothing higher covers",
        trimmed.count == 2 && trimmed[1].kind == .google && trimmed[1].startMinute == 17 * 60 && trimmed[1].endMinute == 22 * 60)
  check("week: VoiceOver reads the day's times joined", WeekView.busyRanges(trimmed).count == 1 && WeekView.busyRanges(trimmed)[0].end == 22 * 60)
  check("week: weekly repeats are their own kind", WeekView.dayBlocks([everyTuesday], on: "2026-11-24", calendar: la).first?.kind == .recurring)
  let clipped = WeekView.clipped(WeekView.dayBlocks([everyTuesday], on: "2026-11-24", calendar: la))
  check("week: all day clips to the view's hours", clipped.first?.top == 360 && clipped.first?.bottom == 1320)
  check("week: starts on Sunday", SetCalendar.ymd(WeekView.weekStart(laDay("2026-11-26"), calendar: la), calendar: la) == "2026-11-22")
}

// Google import
check("import: reads the return status", GoogleImport.returnStatus(URL(string: "tapworship://gcal-import?status=connected")!) == "connected"
      && GoogleImport.returnStatus(URL(string: "https://x.com/gcal-import?status=connected")!) == nil)
check("import: preview grouped by day in order", GoogleImport.byDay([
  .init(ymd: "2026-11-25", startMinute: 600, endMinute: 660),
  .init(ymd: "2026-11-24", startMinute: 900, endMinute: 960),
  .init(ymd: "2026-11-24", startMinute: 540, endMinute: 600),
]).map { "\($0.ymd):\($0.windows.map(\.startMinute))" } == ["2026-11-24:[540, 900]", "2026-11-25:[600]"])

check("import: hours must be a non-empty window inside the day",
      GoogleImport.Hours(fromMinute: 1020, toMinute: 1320).isValid
      && !GoogleImport.Hours(fromMinute: 600, toMinute: 600).isValid
      && !GoogleImport.Hours(fromMinute: 0, toMinute: 1500).isValid)
do {
  var la = Calendar(identifier: .gregorian)
  la.timeZone = TimeZone(identifier: "America/Los_Angeles")!
  let entries = GoogleImport.previewEntries([.init(ymd: "2027-01-04", startMinute: 1020, endMinute: 1080)], calendar: la)
  check("import: preview entries draw as Google blocks on their own day",
        entries.count == 1 && entries[0].fromGoogle == true
        && SetCalendar.ymd(entries[0].startDate!, calendar: la) == "2027-01-04"
        && entries[0].startMinute == 1020)
}

check("import: a preview that ignored the asked-for hours is caught",
      GoogleImport.Preview(windows: [], hours: nil).ignoredHours(.init(fromMinute: 1020, toMinute: 1320))
      && !GoogleImport.Preview(windows: [], hours: .init(fromMinute: 1020, toMinute: 1320)).ignoredHours(.init(fromMinute: 1020, toMinute: 1320))
      && !GoogleImport.Preview(windows: [], hours: nil).ignoredHours(nil))

check("home badge: the tab badges added up, never below zero",
      AppBadge.total(swaps: 2, availabilityOwed: 1, approvals: 3) == 6
      && AppBadge.total(swaps: 0, availabilityOwed: 0, approvals: 0) == 0
      && AppBadge.total(swaps: -1, availabilityOwed: 1, approvals: 0) == 1)

check("home badge: approvals count every admin org, or the shown one on an older site",
      AppBadge.approvals(byOrg: ["a": 2, "b": 5], shownOrg: 2) == 7
      && AppBadge.approvals(byOrg: [:], shownOrg: 0) == 0
      && AppBadge.approvals(byOrg: nil, shownOrg: 3) == 3)

check("splash: an org's own icon replaces the wheel, a Rotaly icon doesn't",
      Branding.SplashLook(appIcon: "ink").splashIcon == nil
      && Branding.SplashLook(appIcon: "teal").splashIcon == nil
      && Branding.SplashLook().splashIcon == nil
      && Branding.SplashLook(appIcon: "sunrise").splashIcon == "sunrise")

section("month heatmap")
check("heat: merged coverage counts an hour once and only 6 AM – 10 PM",
      MonthHeat.coverage([(360, 840), (840, 1320)]) == 1
      && MonthHeat.coverage([(0, 360)]) == 0
      && MonthHeat.coverage([(360, 680)]) == 320.0 / 960)
check("heat: steps by thirds, any block at least 1",
      MonthHeat.step(coverage: 0) == 1 && MonthHeat.step(coverage: 0.33) == 1
      && MonthHeat.step(coverage: 0.5) == 2 && MonthHeat.step(coverage: 0.9) == 3)
do {
  var la = Calendar(identifier: .gregorian)
  la.timeZone = TimeZone(identifier: "America/Los_Angeles")!
  let day = SetCalendar.date(ymd: "2027-01-06", calendar: la)!
  func at(_ s: Int, _ e: Int, _ id: String) -> ApiUnavailability {
    ApiUnavailability(id: id, type: .specific, startMinute: s, endMinute: e, startDate: day)
  }
  // Two overlapping 9–5 blocks: 8 of 16 hours, not 16.
  check("heat: overlapping blocks merge before counting",
        MonthHeat.of([at(540, 1020, "a"), at(600, 1020, "b")], on: "2027-01-06", calendar: la) == .partial(step: 2))
  check("heat: a late-night block still shows",
        MonthHeat.of([at(1380, 1440, "a")], on: "2027-01-06", calendar: la) == .partial(step: 1))
  check("heat: all day is full, nothing is free",
        MonthHeat.of([at(0, 1440, "a")], on: "2027-01-06", calendar: la) == .full
        && MonthHeat.of([], on: "2027-01-06", calendar: la) == .free)
}

section("org branding")
check("brand: classic and unknown keys use the primary icon",
      Branding.alternateIconName(for: "classic") == nil && Branding.alternateIconName(for: nil) == nil
      && Branding.alternateIconName(for: "someday-icon") == nil)
check("brand: a shipped key names its icon set", Branding.alternateIconName(for: "teal") == "AppIcon-teal"
      && Branding.alternateIconName(for: "ink") == "AppIcon-ink")
check("brand: hex parses in every spelling",
      Branding.parseHex("#3e8a9e") == 0x3E8A9E && Branding.parseHex(" 3E8A9E ") == 0x3E8A9E
      && Branding.parseHex("#abc") == 0xAABBCC && Branding.parseHex("teal") == nil && Branding.parseHex(nil) == nil)
// "Nothing changes by default" (Dylan 2026-12-20): an org nobody customised,
// for a member who never picked, is the primary tw icon (no switch, so no iOS
// alert) and the app's own accent.
check("brand: splash defaults = Rotaly mark and wordmark, no line",
      Branding.splashLook(org: nil, icon: "classic") == Branding.SplashLook()
      && Branding.SplashLook().customName == nil && Branding.SplashLook().customIcon == nil
      && Branding.splashLook(org: ApiMyOrg(orgId: "o", orgName: "O", isAdmin: false,
            appName: "Rotaly", loadingMessage: "Hi"), icon: "classic") == Branding.SplashLook())
check("brand: splash wears the org's own name and icon, and never its line",
      { let l = Branding.splashLook(org: ApiMyOrg(orgId: "o", orgName: "O", isAdmin: false,
            appName: "Grace", loadingMessage: "Hi"), icon: "teal")
        return l == Branding.SplashLook(appName: "Grace", appIcon: "teal") }())
check("brand: a splash look remembered with a line still reads",
      (try? JSONDecoder().decode(Branding.SplashLook.self,
        from: Data(#"{"appName":"Grace","appIcon":"teal","loadingMessage":"Hi"}"#.utf8)))
        == Branding.SplashLook(appName: "Grace", appIcon: "teal"))
check("brand: uncustomised = primary icon, app accent",
      Branding.alternateIconName(for: Branding.iconToShow(personal: nil, org: nil)) == nil
      && Branding.alternateIconName(for: Branding.iconToShow(personal: nil, org: "classic")) == nil
      && (Branding.parseHex(nil) ?? Branding.defaultColor) == Branding.defaultColor
      && Branding.colorPresets.first == Branding.defaultColor)
check("brand: first sign-in gets the org's icon", Branding.iconToShow(personal: nil, org: "amber") == "amber")
check("brand: my own pick beats the org's", Branding.iconToShow(personal: "paper", org: "amber") == "paper")
check("brand: an org change doesn't touch my pick", Branding.iconToShow(personal: "paper", org: "ink") == "paper")
check("brand: no pick follows the org's changes", Branding.iconToShow(personal: nil, org: "ink") == "ink")
check("brand: a retired pick falls back to the org, then the default",
      Branding.iconToShow(personal: "gone", org: "teal") == "teal" && Branding.iconToShow(personal: "gone", org: nil) == "classic")
check("brand: hex round-trips with leading zeros", Branding.hexString(0x00FF0A) == "#00ff0a")
check("brand: mix ends where it should",
      Branding.mix(0x000000, 0xFFFFFF, 0) == 0x000000 && Branding.mix(0x000000, 0xFFFFFF, 1) == 0xFFFFFF)
do {
  let a = ApiMyOrg(orgId: "a", orgName: "Youth", isAdmin: false)
  let b = ApiMyOrg(orgId: "b", orgName: "college", isAdmin: true)
  check("brand: my pick wins while I'm still in it", Branding.brandingOrg([a, b], preferred: "a")?.orgId == "a")
  check("brand: otherwise the first org by name", Branding.brandingOrg([a, b], preferred: "gone")?.orgId == "b")
  check("brand: no orgs, no look", Branding.brandingOrg([], preferred: nil) == nil)
}
check("brand: an older server's membership still decodes",
      (try? JSONDecoder().decode(ApiMyOrg.self, from: Data(#"{"orgId":"o","orgName":"O","isAdmin":true}"#.utf8)))?.appIcon == nil)
check("brand: the look decodes",
      (try? JSONDecoder().decode(ApiMyOrg.self, from: Data(##"{"orgId":"o","orgName":"O","isAdmin":true,"appIcon":"navy","brandColor":"#1e3a5f"}"##.utf8)))?.brandColor == "#1e3a5f")
do {
  let req = try? signedIn.makeRequest("PATCH", "/api/orgs/o1", body: ["appIcon": "navy"])
  check("brand: saving the look is a PATCH to the org", req?.httpMethod == "PATCH" && req?.url?.path == "/api/orgs/o1")
}

// OrgFilter: All by default, one org narrows, a stale pick reads as All.
check("all shows every org", OrgFilter.shows(orgId: "a", selected: nil))
check("one org hides others", !OrgFilter.shows(orgId: "b", selected: "a"))
check("one org shows its own", OrgFilter.shows(orgId: "a", selected: "a"))
check("org-less item always shows", OrgFilter.shows(orgId: nil, selected: "a"))
check("default is All", OrgFilter.resolved(nil, orgIds: ["a", "b"]) == nil)
check("remembered org kept", OrgFilter.resolved("a", orgIds: ["a", "b"]) == "a")
check("left org reads as All", OrgFilter.resolved("z", orgIds: ["a", "b"]) == nil)
check("one org = All", OrgFilter.resolved("a", orgIds: ["a"]) == nil)

do {
  let d = Date()
  let rs = [
    ApiAvailabilityRequest(id: "1", startDate: d, endDate: d, orgId: "a", createdAt: d, org: try! JSONDecoder().decode(ApiOrgRef.self, from: Data(#"{"id":"a","name":"Sunday"}"#.utf8))),
    ApiAvailabilityRequest(id: "2", startDate: d, endDate: d, orgId: "b", createdAt: d, org: try! JSONDecoder().decode(ApiOrgRef.self, from: Data(#"{"id":"b","name":"Youth"}"#.utf8))),
    ApiAvailabilityRequest(id: "3", startDate: d, endDate: d, orgId: "a", createdAt: d, org: try! JSONDecoder().decode(ApiOrgRef.self, from: Data(#"{"id":"a","name":"Sunday"}"#.utf8))),
  ]
  let g = Availability.requestsByOrg(rs)
  check("request menu: one section per org, first-seen order", g.map(\.org) == ["Sunday", "Youth"])
  check("request menu: an org keeps all its requests", g.first?.requests.map(\.id) == ["1", "3"])
}

do {
  var cal = Calendar(identifier: .gregorian)
  cal.locale = Locale(identifier: "en_US")
  cal.timeZone = TimeZone(identifier: "America/Los_Angeles")!
  let d = { (y: Int, m: Int, day: Int) in cal.date(from: DateComponents(year: y, month: m, day: day))! }
  let r = ApiAvailabilityRequest(id: "r", startDate: d(2027, 1, 1), endDate: d(2027, 2, 28), orgId: "o", createdAt: d(2026, 12, 1))
  check("short range: two months", Availability.shortRange(r, calendar: cal) == "Jan – Feb 2027")
  let one = ApiAvailabilityRequest(id: "r", startDate: d(2027, 3, 1), endDate: d(2027, 3, 31), orgId: "o", createdAt: d(2026, 12, 1))
  check("short range: one month", Availability.shortRange(one, calendar: cal) == "Mar 2027")
  let cross = ApiAvailabilityRequest(id: "r", startDate: d(2026, 12, 1), endDate: d(2027, 1, 31), orgId: "o", createdAt: d(2026, 11, 1))
  check("short range: across New Year", Availability.shortRange(cross, calendar: cal) == "Dec 2026 – Jan 2027")
}

do {
  let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
  let j = { (p: SetOptionsPatch) in String(decoding: try! enc.encode(p), as: UTF8.self) }
  check("set options: only the field set is sent", j(SetOptionsPatch(isPrivate: true)) == #"{"isPrivate":true}"#)
  check("set options: chat Off sends null", j(SetOptionsPatch(chatLeadDays: .some(nil))) == #"{"groupChatLeadDays":null}"#)
  check("set options: chat days sent", j(SetOptionsPatch(chatLeadDays: 3)) == #"{"groupChatLeadDays":3}"#)
  check("set options: lead label", SetOptions.leadLabel(nil) == "Off" && SetOptions.leadLabel(1) == "1 day before")
}

do {
  let d = Date()
  let t = { (id: String, active: Bool) in ApiMemberTeam(id: id, name: id, roles: [], active: active) }
  let r = { (rid: String, done: Bool) in ApiAdminResponse(requestId: rid, completedAt: done ? d : nil, note: nil) }
  let a = ApiAdminUser(id: "a", name: "A", username: "a", isMD: false, isAdmin: false, teams: [t("sun", true)], availabilityResponses: [r("q", true)])
  let b = ApiAdminUser(id: "b", name: "B", username: "b", isMD: false, isAdmin: false, teams: [t("sun", false)])
  let c = ApiAdminUser(id: "c", name: "C", username: "c", isMD: false, isAdmin: false, teams: [t("youth", true)], availabilityResponses: [r("q", false)])
  let none = ApiAdminUser(id: "n", name: "N", username: "n", isMD: false, isAdmin: false, teams: [])
  let dec = JSONDecoder(); dec.dateDecodingStrategy = .iso8601
  let sunOnly = try! dec.decode(ApiAdminRequest.self, from: Data(#"{"id":"q","startDate":"2027-01-01T08:00:00Z","endDate":"2027-01-31T08:00:00Z","createdAt":"2026-12-01T08:00:00Z","teams":[{"id":"sun","name":"Sunday"}]}"#.utf8))
  let all = try! dec.decode(ApiAdminRequest.self, from: Data(#"{"id":"q","startDate":"2027-01-01T08:00:00Z","endDate":"2027-01-31T08:00:00Z","createdAt":"2026-12-01T08:00:00Z","teams":[]}"#.utf8))
  check("requests: paused on every asked team = not asked", AvailabilityRequests.asked(sunOnly, users: [a, b, c]).map(\.id) == ["a"])
  check("requests: no teams = the whole org, minus the paused", AvailabilityRequests.asked(all, users: [a, b, c, none]).map(\.id) == ["a", "c", "n"])
  check("requests: progress counts completed only", AvailabilityRequests.progress(all, users: [a, b, c]) == (1, 2))
}

check("slack id: cleaned", SlackLink.cleanId(" u0123abcdef ") == "U0123ABCDEF")
check("slack id: junk refused", SlackLink.cleanId("@dylan") == nil && SlackLink.cleanId("U12") == nil)

check("invite text names the org, site and key", JoinKey.invite(orgName: "Sunday", key: "abc", appName: "Rotaly", site: URL(string: "https://tapworship.com")!) == "Join Sunday on Rotaly: https://tapworship.com/join?key=abc (key: abc)")
check("scan: join link", JoinKey.parse(scanned: "https://tapworship.com/join?key=tap-college") == "tap-college")
check("scan: encoded key", JoinKey.parse(scanned: " https://tapworship.com/join?key=a%20b\n") == "a b")
check("scan: bare key", JoinKey.parse(scanned: "dev-sunday-key") == "dev-sunday-key")
check("scan: other site or page is no key", JoinKey.parse(scanned: "https://example.com/menu") == nil && JoinKey.parse(scanned: "https://tapworship.com/join") == nil)
check("scan: sentences and blanks are no key", JoinKey.parse(scanned: "hello there") == nil && JoinKey.parse(scanned: "  ") == nil)
check("join link carries the key", JoinKey.link(key: "a b", site: URL(string: "https://tapworship.com")!).absoluteString == "https://tapworship.com/join?key=a%20b")

check("org DMs: unrecorded is on", OrgNotifications.isOn("COVER_TAKEN", in: nil) && OrgNotifications.isOn("COVER_TAKEN", in: [:]))
check("org DMs: an off is off", !OrgNotifications.isOn("COVER_TAKEN", in: ["COVER_TAKEN": false]))
check("org DMs: all nine kinds", OrgNotifications.kinds.count == 9)

check("every colour preset has a name", Branding.colorPresetNames.count == Branding.colorPresets.count)

do {
  let u = ApiAdminUser(id: "a", name: "A", username: "a", isMD: false, isAdmin: false, teams: [],
                       alwaysInGroupChats: true, slackConnected: true,
                       availabilityResponses: [ApiAdminResponse(requestId: "r", completedAt: nil, note: nil)])
  let renamed = u.with(name: "B")
  check("member copy keeps what it wasn't told to change",
        renamed.name == "B" && renamed.slackConnected == true && renamed.inEveryChat && renamed.availabilityResponses?.count == 1)
}

do {
  let rows = SetShape.rows(rosterSet)
  check("shape: team's seat roles in order, no MD", rows.map(\.key) == ["KEYS", "VOCALS", "DRUMS", "ACOUSTIC_GUITAR"])
  let counts = SetShape.counts(rosterSet)
  check("shape: override over default", counts["VOCALS"] == 2 && counts["KEYS"] == 1)
  check("shape: summary counts seats and says custom", SetShape.summary(rosterSet) == "5 seats · custom")
  var back = counts; back["VOCALS"] = 3
  check("shape: all defaults stores nothing", SetShape.stored(back, rows: rows) == nil)
  check("shape: a change is stored whole", SetShape.stored(counts, rows: rows) == counts)
  let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
  check("shape: default sends null", String(decoding: try! enc.encode(SetShapePatch(slotCapacities: nil)), as: UTF8.self) == #"{"slotCapacities":null}"#)
}

do {
  check("push: a set link opens the set", PushDestination.parse("/calendar?set=s1") == .set("s1")
        && PushDestination.parse("/set-manager?set=s2") == .set("s2"))
  check("push: tabs by path", PushDestination.parse("/schedule") == .availability
        && PushDestination.parse("/approvals") == .approvals
        && PushDestination.parse("/set-manager") == .mySchedule)
  check("push: anything else stays put", PushDestination.parse(nil) == nil && PushDestination.parse("/profile") == nil)
  check("push: token hex", PushToken.hex(Data([0x0a, 0xff, 0x00])) == "0aff00")
  check("push: kinds hide the digest, and approvals from members",
        !PushPrefs.kinds(isAdmin: true).map(\.key).contains("DAILY_DIGEST")
        && PushPrefs.kinds(isAdmin: true).map(\.key).contains("APPROVAL_PENDING")
        && !PushPrefs.kinds(isAdmin: false).map(\.key).contains("APPROVAL_PENDING"))
}

do {
  let old = try JSONDecoder().decode(ApiMyOrg.self, from: Data(#"{"orgId":"o","orgName":"A","isAdmin":true}"#.utf8))
  let new = try JSONDecoder().decode(ApiMyOrg.self, from: Data(#"{"orgId":"o","orgName":"A","isAdmin":true,"appIcon":"classic","brandColor":null}"#.utf8))
  check("look: an older site has none", !old.serverHasLook && new.serverHasLook)
}

// ── Rotaly wordmark in motion ───────────────────────────────────────────
section("rotaly artwork and motion")

check("artwork: reads numbers that run together, and shifts them",
      RotalyArtwork.parse("M224 0L62-528Q1 2 3-4C1,2 3,4 5,6Z", scale: 2, dx: 1, dy: -1)
      == [.move(449, -1), .line(125, -1057), .quad(3, 3, 7, -9), .cubic(3, 3, 7, 7, 11, 11), .close])
check("artwork: five letters and four quarters",
      RotalyArtwork.letters.count == 5 && RotalyArtwork.quarters.count == 4
      && RotalyArtwork.letters.allSatisfy { $0.count > 2 } && RotalyArtwork.quarters.allSatisfy { $0.count > 2 })

do {
  // Every point of every piece, to see they all sit where the box says.
  func points(_ steps: [PathStep]) -> [(Double, Double)] {
    steps.flatMap { step -> [(Double, Double)] in
      switch step {
      case let .move(x, y), let .line(x, y): return [(x, y)]
      case let .quad(_, _, x, y): return [(x, y)]
      case let .cubic(_, _, _, _, x, y): return [(x, y)]
      case .close: return []
      }
    }
  }
  let box = RotalyArtwork.box
  let all = (RotalyArtwork.letters + RotalyArtwork.quarters).flatMap(points)
  check("artwork: every piece sits inside the wordmark's box",
        all.allSatisfy { $0.0 >= box.x && $0.0 <= box.x + box.width && $0.1 >= box.y && $0.1 <= box.y + box.height })
  let center = RotalyArtwork.markCenter
  let reach = RotalyArtwork.quarters.flatMap(points).map { max(abs($0.0 - center.x), abs($0.1 - center.y)) }.max() ?? 0
  check("artwork: the wheel fits its square, and nearly fills it",
        reach <= RotalyArtwork.markSide / 2 && reach > RotalyArtwork.markSide / 2 - 20)
  // Top left, top right, bottom left, bottom right: the spinner and the
  // amber quarter depend on that order.
  let sides = RotalyArtwork.quarters.map { quarter -> (Bool, Bool) in
    let p = points(quarter)
    let x = p.map(\.0).reduce(0, +) / Double(p.count)
    let y = p.map(\.1).reduce(0, +) / Double(p.count)
    return (x > center.x, y > center.y)
  }
  check("artwork: the quarters are in reading order",
        sides.map { "\($0.0)\($0.1)" } == ["falsefalse", "truefalse", "falsetrue", "truetrue"])
}

do {
  let first = LaunchMotion.frame(at: 0)
  check("launch: starts with nothing showing",
        first.quarters.allSatisfy { $0.opacity == 0 } && first.letters.allSatisfy { $0.opacity == 0 })
  check("launch: the ring forms big, in the middle of the word",
        first.markScale > 2 && abs(RotalyArtwork.markCenter.x + first.markDX - (RotalyArtwork.box.x + RotalyArtwork.box.width / 2)) < 1)
  let ring = LaunchMotion.frame(at: LaunchMotion.at(0.7))
  check("launch: the amber quarter arrives last",
        LaunchMotion.frame(at: LaunchMotion.at(0.2)).quarters[RotalyArtwork.amberQuarter].opacity == 0
        && LaunchMotion.frame(at: LaunchMotion.at(0.2)).quarters[0].opacity > 0
        && ring.quarters.allSatisfy { $0.opacity == 1 && abs($0.dx) < 0.001 && abs($0.dy) < 0.001 })
  check("launch: no letter shows before the ring starts to roll aside",
        ring.letters.allSatisfy { $0.opacity == 0 })
  let end = LaunchMotion.settled
  check("launch: ends as the plain wordmark",
        end.quarters.allSatisfy { $0 == LaunchMotion.Piece(dx: 0, dy: 0, opacity: 1) }
        && end.letters.allSatisfy { $0 == LaunchMotion.Piece(dx: 0, dy: 0, opacity: 1) }
        && end.markDX == 0 && end.markDY == 0 && end.markScale == 1
        && end.markDegrees.truncatingRemainder(dividingBy: 360) == 0)
  check("launch: it has settled a little before it leaves", LaunchMotion.frame(at: LaunchMotion.duration - 0.2) == end)
  check("launch: an empty page for the lead, then the pieces",
        LaunchMotion.frame(at: LaunchMotion.lead - 0.01).quarters.allSatisfy { $0.opacity == 0 }
        && LaunchMotion.frame(at: LaunchMotion.lead + 0.2).quarters[0].opacity > 0)
  check("launch: 0.3 s lead, then 2.3 s of motion; the glide slowed to match",
        abs(LaunchMotion.lead - 0.3) < 1e-9 && abs(LaunchMotion.duration - 2.6) < 1e-9
        && abs(LaunchMotion.glide - 0.5 * 2.3 / 1.7) < 1e-9)
  let beats = LaunchMotion.haptics(glidesToSignIn: false)
  let taps = beats.filter { $0.duration == 0 }
  check("launch haptics: four landing taps, amber last and firmest, then the settle",
        taps.count == 5 && taps[3].intensity > taps[0].intensity
        && abs(taps[3].time - LaunchMotion.at(0.05 + 0.24 + 0.38)) < 1e-9
        && abs(taps[4].time - LaunchMotion.at(1.07)) < 1e-9)
  check("launch haptics: one soft rumble over the roll, all inside the animation",
        beats.filter { $0.duration > 0 }.count == 1
        && beats.allSatisfy { $0.time > LaunchMotion.lead && $0.time + $0.duration <= LaunchMotion.duration && $0.intensity <= 0.6 })
  check("launch haptics: a light tap as the word lands on sign-in, only when it glides there",
        LaunchMotion.haptics(glidesToSignIn: true).count == beats.count + 1
        && LaunchMotion.haptics(glidesToSignIn: true).last!.time == LaunchMotion.duration + LaunchMotion.glide)
  check("launch: leaving runs 0 to 1 and stops there",
        LaunchMotion.leaving(0, over: 0.5) == 0 && LaunchMotion.leaving(0.5, over: 0.5) == 1
        && LaunchMotion.leaving(9, over: 0.5) == 1 && LaunchMotion.leaving(-1, over: 0.5) == 0)
}

do {
  // Switching org: the old org's content never shows under the new name.
  check("org switch: stale only once content is from another org",
        OrgSwitch.isStale(chosen: "b", shown: "a") && !OrgSwitch.isStale(chosen: "a", shown: "a")
        && !OrgSwitch.isStale(chosen: "b", shown: nil) && !OrgSwitch.isStale(chosen: nil, shown: "a"))
  check("org switch: a quick answer (0.1 s) gets no wheel, just a blank beat",
        OrgSwitch.cover(at: 0.05, answeredAt: 0.1) == .blank && OrgSwitch.cover(at: 0.15, answeredAt: 0.1) == .none
        && OrgSwitch.cover(at: 0.25, answeredAt: 0.1) == .none)
  check("org switch: a slow answer shows the wheel from 0.2 s, held 0.4 s",
        OrgSwitch.cover(at: 0.1, answeredAt: 0.3) == .blank && OrgSwitch.cover(at: 0.3, answeredAt: 0.3) == .wheel
        && OrgSwitch.cover(at: 0.55, answeredAt: 0.3) == .wheel && OrgSwitch.cover(at: 0.61, answeredAt: 0.3) == .none)
  check("org switch: a long load keeps the wheel until the answer",
        OrgSwitch.cover(at: 3, answeredAt: nil) == .wheel && OrgSwitch.cover(at: 2.9, answeredAt: 3) == .wheel
        && OrgSwitch.cover(at: 3.01, answeredAt: 3) == .none)
  check("org switch: the hold counts from when the wheel came up",
        OrgSwitch.holdLeft(shownFor: 0.1) == 0.4 - 0.1 && OrgSwitch.holdLeft(shownFor: 2) == 0)
  check("org switch: switching again drops the older answer",
        !OrgSwitch.accepts(answerFor: "a", chosen: "b") && OrgSwitch.accepts(answerFor: "b", chosen: "b")
        && OrgSwitch.accepts(answerFor: "a", chosen: nil))
}

do {
  // The on-phone stuck log: newest last, capped, round-trips, no surprises.
  let t0 = Date(timeIntervalSince1970: 1_800_000_000)
  var log: [Hiccups.Entry] = []
  for i in 0..<25 { log = Hiccups.adding(.init(at: t0.addingTimeInterval(Double(i)), what: "Requests load", detail: "#\(i)"), to: log) }
  check("hiccups: keeps only the latest 20", log.count == Hiccups.limit && log.first?.detail == "#5" && log.last?.detail == "#24")
  check("hiccups: survive a save and reload", Hiccups.decode(Hiccups.encode(log)) == log && Hiccups.decode(nil).isEmpty && Hiccups.decode(Data("junk".utf8)).isEmpty)
  check("hiccups: one plain line each for Copy",
        Hiccups.text([.init(at: t0, what: "Tab swipe", detail: "held over 2 s")], timeZone: TimeZone(identifier: "UTC")!) == "2027-01-15 08:00:00 · Tab swipe · held over 2 s")
  check("hiccups: durations read plainly", Hiccups.seconds(10) == "10 s" && Hiccups.seconds(65.4) == "1 min 5 s")
}

check("timeouts: page loads give up at 15 s, writes and Google reads keep 60 s",
      APIClient.timeout(method: "GET", path: "/api/admin/availability-request") == 15
      && APIClient.timeout(method: "POST", path: "/api/admin/availability-request") == 60
      && APIClient.timeout(method: "PATCH", path: "/api/me") == 60
      && APIClient.timeout(method: "GET", path: "/api/google-calendar/import/preview?requestId=x") == 60
      && (try? APIClient(baseURL: URL(string: "https://example.com")!, token: { nil }).makeRequest("GET", "/api/me"))?.timeoutInterval == 15)

do {
  // The tab swipe's touch block lapses by the clock, whatever events go missing.
  let t = Date(timeIntervalSince1970: 1_800_000_000)
  var lock = TouchLock()
  check("touch lock: off until a swipe moves", !lock.isLocked(at: t))
  var drag = TouchLock()
  for i in 0..<50 { drag.moved(at: t.addingTimeInterval(Double(i) * 0.016), pulled: true) }   // a 0.8 s drag at 60 fps
  let last = t.addingTimeInterval(49 * 0.016)
  check("touch lock: on through a drag, and while a finger rests mid-swipe",
        drag.isLocked(at: last.addingTimeInterval(1.0)))
  check("touch lock: returns by itself even if the swipe's end is never seen",
        !drag.isLocked(at: last.addingTimeInterval(TouchLock.stillHold)) && !drag.isLocked(at: last.addingTimeInterval(3600)))
  drag.moved(at: last.addingTimeInterval(0.3), pulled: false)   // let go
  check("touch lock: held just past letting go, then off",
        drag.isLocked(at: last.addingTimeInterval(0.3 + TouchLock.hold - 0.01)) && !drag.isLocked(at: last.addingTimeInterval(0.3 + TouchLock.hold)))
  lock.moved(at: t, pulled: false)
  check("touch lock: a stray change with nothing pulled lasts only the short hold", !lock.isLocked(at: t.addingTimeInterval(TouchLock.hold)))
}

section("tab swipe")
check("tab swipe: a level start is a swipe, a steep one a scroll, at once",
      TabSwipe.isSideways(CGSize(width: -12, height: 3)) == true && TabSwipe.isSideways(CGSize(width: 3, height: 12)) == false)
check("tab swipe: a slanted start waits, then goes to whichever is ahead",
      TabSwipe.isSideways(CGSize(width: -10, height: 8)) == nil
      && TabSwipe.isSideways(CGSize(width: -28, height: 20)) == true
      && TabSwipe.isSideways(CGSize(width: 20, height: 28)) == false)
check("tab swipe: a quick flick is decided when the finger lifts",
      TabSwipe.isSideways(CGSize(width: -12, height: 9), ended: true) == true
      && TabSwipe.isSideways(CGSize(width: 9, height: 12), ended: true) == false)
check("tab swipe: a pull or a flick switches, a nudge doesn't",
      TabSwipe.step(translation: CGSize(width: -95, height: 0), predicted: CGSize(width: -95, height: 0)) == 1
      && TabSwipe.step(translation: CGSize(width: 40, height: 0), predicted: CGSize(width: 200, height: 0)) == -1
      && TabSwipe.step(translation: CGSize(width: -40, height: 0), predicted: CGSize(width: -60, height: 0)) == nil)
check("tab swipe: a row keeps only the direction its actions open",
      RowSwipe.trailing.owns(dx: -20) && !RowSwipe.trailing.owns(dx: 20)
      && RowSwipe.leading.owns(dx: 20) && !RowSwipe.leading.owns(dx: -20)
      && RowSwipe.both.owns(dx: 20) && RowSwipe.both.owns(dx: -20))

check("spinner: a quarter turn a beat, resting at the end of each",
      SpinnerMotion.degrees(at: 0) == 0
      && SpinnerMotion.degrees(at: SpinnerMotion.beat * 0.9) == 90
      && SpinnerMotion.degrees(at: SpinnerMotion.beat * 3) == 270
      && SpinnerMotion.degrees(at: SpinnerMotion.beat * 0.3) > 0 && SpinnerMotion.degrees(at: SpinnerMotion.beat * 0.3) < 90)
check("spinner: with Reduce Motion the highlight goes round clockwise from the amber quarter",
      (0..<5).map { SpinnerMotion.litQuarter(at: Double($0) * SpinnerMotion.beat + 0.01) } == [1, 3, 2, 0, 1])

section("guided tour")
check("tour: members get five steps, admins seven, same order",
      Tour.steps(isAdmin: false).count == 5 && Tour.steps(isAdmin: true).count == 7
      && Array(Tour.steps(isAdmin: true).prefix(5)) == Tour.steps(isAdmin: false)
      && Tour.steps(isAdmin: false).map(\.spot) == [.day, .confirm, .cover, .addMenu, .submit]
      && Tour.steps(isAdmin: true).suffix(2).map(\.spot) == [.approve, .qrCode])
check("tour: first step has Next alone, later ones Previous too, the last says Done",
      Tour.primaryTitle(at: 0, of: 5) == "Next" && !Tour.showsPrevious(at: 0)
      && Tour.showsPrevious(at: 1) && Tour.primaryTitle(at: 3, of: 5) == "Next"
      && Tour.primaryTitle(at: 4, of: 5) == "Done" && Tour.primaryTitle(at: 4, of: 7) == "Next"
      && Tour.primaryTitle(at: 6, of: 7) == "Done")
check("tour: opens by itself for someone new with an org, nothing else up",
      Tour.firstRun(seen: false, signedInBeforeTour: false, hasOrg: true, openedFromLink: false, somethingShowing: false) == .open)
check("tour: once only — never again once shown, even with everything else clear",
      Tour.firstRun(seen: true, signedInBeforeTour: false, hasOrg: true, openedFromLink: false, somethingShowing: false) == .done
      && Tour.firstRun(seen: true, signedInBeforeTour: true, hasOrg: true, openedFromLink: true, somethingShowing: true) == .done)
check("tour: someone signed in before the update is marked seen, not shown",
      Tour.firstRun(seen: false, signedInBeforeTour: true, hasOrg: true, openedFromLink: false, somethingShowing: false) == .markSeen
      && Tour.firstRun(seen: false, signedInBeforeTour: true, hasOrg: false, openedFromLink: true, somethingShowing: true) == .markSeen)
check("tour: waits for an org (after the join screen)",
      Tour.firstRun(seen: false, signedInBeforeTour: false, hasOrg: false, openedFromLink: false, somethingShowing: false) == .notNow)
check("tour: never over a notification/link launch or anything already showing",
      Tour.firstRun(seen: false, signedInBeforeTour: false, hasOrg: true, openedFromLink: true, somethingShowing: false) == .notNow
      && Tour.firstRun(seen: false, signedInBeforeTour: false, hasOrg: true, openedFromLink: false, somethingShowing: true) == .notNow)
check("tour: shown is remembered per account",
      Tour.seenKey(userID: "a") != Tour.seenKey(userID: "b") && Tour.seenKey(userID: "a").hasPrefix("tour.seen."))
check("tour: a swipe past either end stays put",
      Tour.clamp(-1, count: 5) == 0 && Tour.clamp(5, count: 5) == 4 && Tour.clamp(2, count: 5) == 2)
check("tour: never says \"set\", one short sentence each",
      Tour.steps(isAdmin: true).allSatisfy { step in
        let words = (step.kicker + " " + step.sentence).lowercased()
          .split(whereSeparator: { !$0.isLetter && $0 != "'" })
        return !words.contains("set") && !words.contains("sets")
          && step.sentence.count <= 52 && !step.sentence.contains(".")
      })

checkSameAnswers()

// ── AI assistant ────────────────────────────────────────────────────────
section("assistant")

check("the button shows on Admin › Team only",
      AssistantPlacement.page(onAdminTab: true, adminSection: "team", pushed: false, searching: false, readOnly: false, ready: true) == .team)
check("no button on another section, pushed, searching, read-only or without AI",
      [
        AssistantPlacement.page(onAdminTab: true, adminSection: "approvals", pushed: false, searching: false, readOnly: false, ready: true),
        AssistantPlacement.page(onAdminTab: false, adminSection: "team", pushed: false, searching: false, readOnly: false, ready: true),
        AssistantPlacement.page(onAdminTab: true, adminSection: "team", pushed: true, searching: false, readOnly: false, ready: true),
        AssistantPlacement.page(onAdminTab: true, adminSection: "team", pushed: false, searching: true, readOnly: false, ready: true),
        AssistantPlacement.page(onAdminTab: true, adminSection: "team", pushed: false, searching: false, readOnly: true, ready: true),
        AssistantPlacement.page(onAdminTab: true, adminSection: "team", pushed: false, searching: false, readOnly: false, ready: false),
      ].allSatisfy { $0 == nil })

let assistantJSON = """
{ "reply": "Sam can join Youth.",
  "suggestions": [
    { "label": "Add Sam to Youth as Keys", "action": { "do": "join", "userId": "u_s", "teamId": "t_y", "roles": ["KEYS"] } },
    { "label": "Remove Lee from the org", "danger": true, "warning": "Lee is on 2 upcoming sets", "action": { "do": "remove", "userId": "u_l" } },
    { "label": "Something newer", "action": { "do": "teleport", "userId": "u_s" } },
    { "label": "Sam plays Bass too", "action": { "do": "roles", "userId": "u_s", "teamId": "t_y", "add": ["BASS"], "remove": [] } }
  ],
  "refused": ["Granting admin stays a button."] }
"""
let assistantReply = try? TapWorship.makeDecoder().decode(AssistantReply.self, from: Data(assistantJSON.utf8))
check("an assistant answer decodes", assistantReply?.reply == "Sam can join Youth.")
check("an unknown change is skipped, not fatal", assistantReply?.suggestions.count == 3)
check("danger and warning come through",
      assistantReply?.suggestions[1].danger == true && assistantReply?.suggestions[1].warning == "Lee is on 2 upcoming sets")
check("refused comes through", assistantReply?.refused == ["Granting admin stays a button."])

let sam = ApiAdminUser(id: "u_s", name: "Sam", username: "sam", isMD: false, isAdmin: false,
                       teams: [ApiMemberTeam(id: "t_a", name: "Sunday", roles: ["VOX"], active: true)])
let steps = AssistantApply.steps(
  [
    .join(userId: "u_s", teamId: "t_y", roles: ["KEYS"]),
    .roles(userId: "u_s", teamId: "t_y", add: ["BASS", "KEYS"], remove: []),
    .leave(userId: "u_s", teamId: "t_a"),
    .director(userId: "u_s", on: true),
    .remove(userId: "u_l"),
  ],
  users: [sam])
check("join sends that team's roles", steps[0] == .update(userId: "u_s", patch: .init(teamRoles: ["t_y": ["KEYS"]])))
check("roles builds on what the earlier join gave them, each once",
      steps[1] == .update(userId: "u_s", patch: .init(teamRoles: ["t_y": ["KEYS", "BASS"]])))
check("leave sends the whole list left, joined team included",
      steps[2] == .update(userId: "u_s", patch: .init(teamIds: ["t_y"])))
check("director and remove", steps[3] == .update(userId: "u_s", patch: .init(isMD: true)) && steps[4] == .remove(userId: "u_l"))

check("the assistant gets 120 s, other writes keep 60",
      APIClient.timeout(method: "POST", path: "/api/admin/assistant") == 120
        && APIClient.timeout(method: "POST", path: "/api/admin/users/u") == 60)
if let req = try? signedIn.makeRequest(
  "POST", "/api/admin/assistant",
  body: AssistantAsk(view: "team", turns: [AssistantTurn(from: .admin, text: "Who?")]), orgId: "o_1"),
   let body = req.httpBody.flatMap({ try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) {
  check("the ask names the page and the turns",
        body["view"] as? String == "team" && (body["turns"] as? [[String: Any]])?.first?["from"] as? String == "admin")
} else {
  check("the ask encodes", false)
}

// ── Result ──────────────────────────────────────────────────────────────
print("\n\(ran - failures)/\(ran) checks passed")

if failures > 0 {
  print("\(failures) FAILED")
  exit(1)
}
print("OK")
