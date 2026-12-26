import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import TapWorshipKit

// The assistant's protocol on the phone: every event kind as POST
// /api/assistant writes it (lib/assistant/protocol.ts, one JSON object per
// line), lines cut anywhere by the network, kinds this app doesn't know,
// where the button shows, and the pure halves of Apply and Undo.

/// An answer with one of everything, in the server's own spelling.
let assistantFixture = """
{"type":"status","text":"Looking through the calendar"}
{"type":"text","text":"Your next set is "}
{"type":"text","text":"Sunday Morning — café at 9."}
{"type":"screen","action":{"do":"go","page":"my-schedule"}}
{"type":"screen","action":{"do":"date","date":"2027-01-10"}}
{"type":"screen","action":{"do":"filter","teamId":"t_y","text":""}}
{"type":"screen","action":{"do":"open-set","setId":"set_1"}}
{"type":"screen","action":{"do":"point","setIds":["set_1"]}}
{"type":"screen","action":{"do":"teleport"}}
{"type":"screen","action":{"do":"go","page":"billing"}}
{"type":"change","suggestion":{"id":"c1","label":"Confirm Sunday Morning, Jan 10","change":{"do":"my.confirm","assignmentIds":["a_1"]}}}
{"type":"change","suggestion":{"id":"c2","label":"Remove Lee from the org","danger":true,"warning":"Lee is on 2 upcoming sets","change":{"do":"team.remove","userId":"u_l"}}}
{"type":"change","suggestion":{"id":"c3","label":"Fill the open seats","change":{"do":"plan.seat","key":"k","role":"KEYS","outUserId":null,"inUserId":"u_s"}}}
{"type":"change","suggestion":{"id":"c4","label":"Rename to Youth Night","change":{"do":"set.edit","setId":"set_1","label":null}}}
{"type":"refused","text":"Granting admin stays a button."}
{"type":"sparkle","text":"a newer server's event"}
not json at all
{"type":"next","prompts":["Confirm my sets","Who needs cover?","Show me next month","A fourth"]}
{"type":"done"}
"""

func checkAssistant(signedIn: APIClient) {
  section("assistant · the stream")

  var whole = AssistantLineSplitter()
  let events = whole.feed(Data(assistantFixture.utf8)) + whole.finish()
  check("every event the app knows comes through, the rest are skipped", events.count == 14)
  check("status and words", events.first == .status("Looking through the calendar") && events[1] == .text("Your next set is "))
  check("a go move", events[3] == .screen(.go(page: .mySchedule, tab: nil)))
  check("a date move", events[4] == .screen(.date("2027-01-10")))
  check("a filter keeps \"\" (clear) apart from absent",
        events[5] == .screen(.filter(text: "", status: nil, teamId: "t_y")))
  check("open-set and point", events[6] == .screen(.openSet("set_1")) && events[7] == .screen(.point(setIds: ["set_1"], userIds: [])))
  if case .change(let s) = events[8] {
    check("a change: id, label, its change", s.id == "c1" && s.change == .myConfirm(assignmentIds: ["a_1"]) && !s.danger)
  } else { check("a change decodes", false) }
  if case .change(let s) = events[9] {
    check("danger and warning come through", s.danger && s.warning == "Lee is on 2 upcoming sets")
  } else { check("a dangerous change decodes", false) }
  if case .change(let s) = events[10] {
    check("a null label is \"clear it\", not \"leave it\"", s.change == .setEdit(setId: "set_1", startsAt: nil, durationMinutes: nil, label: .some(nil)))
  } else { check("set.edit decodes", false) }
  check("refused", events[11] == .refused("Granting admin stays a button."))
  check("next keeps three", events[12] == .next(["Confirm my sets", "Who needs cover?", "Show me next month"]))
  check("done last", events.last == .done)

  // The same bytes, cut every 7 bytes: through "café" and "—" too.
  var cut = AssistantLineSplitter()
  let bytes = Array(assistantFixture.utf8)
  var pieces: [AssistantEvent] = []
  for start in stride(from: 0, to: bytes.count, by: 7) {
    pieces += cut.feed(Data(bytes[start..<min(start + 7, bytes.count)]))
  }
  pieces += cut.finish()
  check("lines cut anywhere, letters cut in half, read the same", pieces == events)

  var held = AssistantLineSplitter()
  check("half a line waits for the rest", held.feed(Data(#"{"type":"te"#.utf8)).isEmpty)
  check("a last line without its newline still counts", held.feed(Data(#"xt","text":"hi"}"#.utf8)).isEmpty && held.finish() == [.text("hi")])
  check("an error event carries the server's words",
        AssistantStream.event(line: #"{"type":"error","text":"You've used today's 30 questions."}"#) == .error("You've used today's 30 questions."))
  check("every web-only move still decodes, so it can be refused in words",
        AssistantStream.event(line: #"{"type":"screen","action":{"do":"preview","from":"2027-01-01","to":"2027-01-31"}}"#)
          == .screen(.preview(from: "2027-01-01", to: "2027-01-31")))

  section("assistant · the conversation")
  check("a conversation per person per org", AssistantChat.key(userId: "u1", orgId: "o1") != AssistantChat.key(userId: "u1", orgId: "all")
    && AssistantChat.key(userId: "u1", orgId: "o1") != AssistantChat.key(userId: "u2", orgId: "o1"))
  var answer = AssistantMessage.blankAnswer(id: "m")
  for e in events { answer = AssistantChat.with(e, answer) }
  check("words join into one run", answer.words == "Your next set is Sunday Morning — café at 9.")
  check("status clears once words come", answer.status.isEmpty)
  check("changes the app can apply become cards", answer.items.map(\.id) == ["c1", "c2", "c4"])
  var leading = AssistantChat.with(.text("  \nHi"), .blankAnswer())
  leading = AssistantChat.with(.text(" there"), leading)
  check("an answer starts at its first letter", leading.words == "Hi there")
  let failed = AssistantChat.with(.error("Limit reached."), .blankAnswer())
  check("an error ends the answer", failed.state == .failed && failed.error == "Limit reached.")

  answer.items[0].state = .applied
  let settled = AssistantChat.settleOpen([answer])
  check("cards nobody answered are a no once the talk moves on",
        settled[0].items.map(\.state) == [.applied, .dismissed, .dismissed])
  answer.parts.append(AssistantPart(kind: .move, text: "Opened My Schedule", moveState: .done))
  let turns = AssistantChat.turns([.person("When do I serve?"), settled[0].with(parts: answer.parts), failed])
  check("the server hears both sides, failed answers left out", turns.map(\.from) == ["person", "assistant"])
  let afterFailure = AssistantChat.turns([.person("busy"), failed, .person("When do I serve?")])
  check("a failed question isn't sent again with the next one",
        afterFailure.map(\.text) == ["When do I serve?"])
  check("moves are told in brackets", turns.last?.text.hasSuffix("[Opened My Schedule]") == true)
  check("what became of each card goes along",
        turns.last?.changes?.map(\.outcome) == ["applied", "dismissed", "dismissed"])
  let stopped = AssistantChat.settle(
    AssistantMessage.blankAnswer().with(parts: [AssistantPart(kind: .move, text: "Opening", moveState: .running)]),
    stopped: true, failure: nil)
  check("a stopped answer leaves no move running", stopped.state == .stopped && stopped.parts[0].moveState == .skipped)

  section("assistant · the request")
  let ask = AssistantRequest(
    orgId: "all",
    screen: AssistantScreenState(path: AssistantPage.mySchedule.path, about: ["My Schedule lists 3 seats."], can: ["go", "org", "view"]),
    turns: [AssistantChatTurn(from: "person", text: "When?")])
  if let req = try? signedIn.assistantRequest(ask),
     let body = req.httpBody.flatMap({ try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) {
    let screen = body["screen"] as? [String: Any]
    check("POST /api/assistant with the bearer token",
          req.httpMethod == "POST" && req.url?.path == "/api/assistant" && req.value(forHTTPHeaderField: "Authorization") == "Bearer tok123")
    check("the body is the web's: orgId, screen {path, about, can}, turns",
          body["orgId"] as? String == "all" && screen?["path"] as? String == "/set-manager"
            && (screen?["can"] as? [String]) == ["go", "org", "view"]
            && (body["turns"] as? [[String: Any]])?.first?["from"] as? String == "person")
    check("a turn with no changes doesn't send the key", (body["turns"] as? [[String: Any]])?.first?["changes"] == nil)
  } else {
    check("the request encodes", false)
  }
  check("the assistant gets 120 s, other writes keep 60",
        APIClient.timeout(method: "POST", path: "/api/assistant") == 120
          && APIClient.timeout(method: "POST", path: "/api/admin/users/u") == 60)

  section("assistant · where the button shows")
  func place(_ tab: AssistantTab, _ section: String = "approvals", set: Bool = false, other: Bool = false,
             searching: Bool = false, popup: Bool = false, readOnly: Bool = false, ready: Bool = true) -> AssistantPage? {
    AssistantPlacement.page(tab: tab, adminSection: section, pushedSet: set, pushedOther: other,
                            searching: searching, popup: popup, readOnly: readOnly, ready: ready)
  }
  check("every main screen has it",
        place(.calendar) == .calendar && place(.mySchedule) == .mySchedule && place(.availability) == .availability
          && place(.admin, "approvals") == .approvals && place(.admin, "team") == .team
          && place(.admin, "sets") == .adminSets && place(.admin, "requests") == .requests)
  check("a set's own page has it", place(.calendar, set: true) == .set && place(.mySchedule, set: true) == .set)
  check("not on Settings, another pushed page, a sheet, searching, read-only, or without AI",
        [place(.account), place(.admin, "team", other: true), place(.calendar, popup: true),
         place(.admin, "team", searching: true), place(.calendar, readOnly: true), place(.availability, ready: false)]
          .allSatisfy { $0 == nil })
  check("each page names the web page the server knows",
        AssistantPage.team.path == "/users" && AssistantPage.availability.path == "/schedule" && AssistantPage.requests.path == "/create")
  check("going to a web page lands on its phone screen",
        AssistantPlacement.destination(.team, tab: nil) == (.admin, "team")
          && AssistantPlacement.destination(.create, tab: "weekly sets") == (.admin, "sets")
          && AssistantPlacement.destination(.create, tab: nil) == (.admin, "requests")
          && AssistantPlacement.destination(.profile, tab: nil) == (.account, nil))
  let views = [(key: "month", label: "Month"), (key: "week", label: "Week")]
  check("a view by key, label or part of one",
        AssistantChoice.find("Week", in: views) == "week" && AssistantChoice.find("mon", in: views) == "month"
          && AssistantChoice.find("the week view", in: views) == "week" && AssistantChoice.find("year", in: views) == nil)

  section("assistant · apply and undo")
  let sam = ApiAdminUser(id: "u_s", name: "Sam", username: "sam", isMD: false, isAdmin: false,
                         teams: [ApiMemberTeam(id: "t_a", name: "Sunday", roles: ["VOX"], active: true)])
  check("roles builds on what they play, each once",
        AssistantApply.teamPatch(.teamRoles(userId: "u_s", teamId: "t_a", add: ["BASS", "VOX"], remove: []), person: sam)
          == MemberPatchValue(teamRoles: ["t_a": ["VOX", "BASS"]]))
  check("leave sends the whole list left",
        AssistantApply.teamPatch(.teamLeave(userId: "u_s", teamId: "t_a"), person: sam) == MemberPatchValue(teamIds: []))
  check("undoing a join of a new team puts the old list back",
        AssistantApply.undoTeam(.teamJoin(userId: "u_s", teamId: "t_y", roles: ["KEYS"]), before: sam, orgId: "o")
          == [.member(userId: "u_s", patch: MemberPatchValue(teamIds: ["t_a"]), orgId: "o")])
  check("undoing a leave restores roles and active",
        AssistantApply.undoTeam(.teamLeave(userId: "u_s", teamId: "t_a"), before: sam, orgId: "o")
          == [.member(userId: "u_s", patch: MemberPatchValue(teamRoles: ["t_a": ["VOX"]], teamActive: ["t_a": true]), orgId: "o")])
  check("removing someone has no undo", AssistantApply.undoTeam(.teamRemove(userId: "u_s"), before: sam, orgId: "o").isEmpty)

  let setJSON = { (status: String, md: String?) in """
  {"id":"set_1","label":"Sunday","startsAt":"2027-01-10T17:00:00.000Z","durationMinutes":90,"notes":null,
   "requiresMD":false,"isPrivate":false,"mdUserId":\(md.map { "\"\($0)\"" } ?? "null"),"slotCapacities":null,"groupChatLeadDays":null,
   "teamId":"t_a","team":null,"org":null,"spotifyPlaylistUrl":null,
   "assignments":[{"id":"a_1","role":"KEYS","status":"\(status)","user":{"id":"u_l","name":"Lee","isMD":false}}]}
  """ }
  let decoder = TapWorship.makeDecoder()
  let pendingSet = try? decoder.decode(ApiSet.self, from: Data(setJSON("PENDING", nil).utf8))
  let confirmedSet = try? decoder.decode(ApiSet.self, from: Data(setJSON("CONFIRMED", nil).utf8))
  if let pendingSet, let confirmedSet {
    let swap = AssistantApply.seatDiff(role: "KEYS", outUserId: "u_l", inUserId: "u_s", set: pendingSet)
    check("a swap is a reassignment of that seat", swap?.reassigned.first?.id == "a_1" && swap?.reassigned.first?.userId == "u_s")
    check("a seat that's gone is refused", AssistantApply.seatDiff(role: "BASS", outUserId: "u_l", inUserId: nil, set: pendingSet) == nil)
    let undo = AssistantApply.undoSeat(role: "KEYS", outUserId: "u_l", inUserId: nil, before: pendingSet, after: pendingSet)
    if case .roster(_, let diff)? = undo.first {
      check("undoing a removal adds them back", diff.added.first?.userId == "u_l")
    } else { check("a removal has an undo", false) }
    check("no undo that would un-confirm someone",
          AssistantApply.undoSeat(role: "KEYS", outUserId: "u_l", inUserId: nil, before: confirmedSet, after: confirmedSet).isEmpty)
  } else {
    check("the set fixture decodes", false)
  }

  check("days in a row become one run",
        AssistantDates.dayRuns(["2027-01-03", "2027-01-01", "2027-01-02", "2027-01-05"]).map { "\($0.start)…\($0.end)" }
          == ["2027-01-01…2027-01-03", "2027-01-05…2027-01-05"])
  check("not a date", AssistantDates.date("2027-02-30", calendar: Calendar(identifier: .gregorian)) == nil)
  let scope = AssistantScope(orgId: "o_2", adminOrgIds: ["o_1", "o_2"])
  check("the org in view is tried first", scope.orgsToTry == ["o_2", "o_1"])
  check("under All, every admin org in order", AssistantScope(orgId: "all", adminOrgIds: ["o_1", "o_2"]).orgsToTry == ["o_1", "o_2"])
}

extension AssistantMessage {
  func with(parts: [AssistantPart]) -> AssistantMessage {
    var m = self
    m.parts = parts
    return m
  }
}
