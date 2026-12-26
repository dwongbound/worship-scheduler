// A stand-in for an AI service, so the assistant's real route can be run end to
// end (browser tests, the iPhone app, by hand) with no key and no cost. It
// speaks OpenAI's streaming chat completions and follows a script: there is no
// AI in here.
//
//   node tests/fake-ai.mjs 3299
//
// and start the app with
//
//   AI_BASE_URL=http://localhost:3299/v1 AI_MODEL=fake npm run dev
//
// WHAT TO TYPE. Every line of the message that starts with "!" is one tool call
// and gets a round of its own, "&" adds a call to the same round, and what's
// left is the reply:
//
//   !find_sets {}
//   !change_sets {"changes":[{"do":"delete","set":"$c"}]}
//   That set would go.
//
// "$c" is the first set in the latest answer (likewise $p, $a, $t…) and
// "$Kate" is the short name of whoever's name starts that way.
//
// What the app sends it is printed here, tool answers included.
//
// Or say one of PHRASES below. "decline", "stop halfway", "break", "busy" and
// "think slowly" are the ways a real one goes wrong.
import { createServer } from "node:http";

const PORT = Number(process.argv[2] ?? 3299);

const tomorrow = () => day(1);
/** The day so many days from now, "YYYY-MM-DD", on this computer's clock. */
function day(ahead) {
  const d = new Date();
  d.setDate(d.getDate() + ahead);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}

/** Ordinary sentences, each with the script it stands for. */
const PHRASES = [
  [/my schedule|when am i/i, () => `!my_schedule {}\nHere's what you have coming up.\nNEXT: Confirm my sets | Who needs cover?`],
  [/confirm my/i, () => `!my_schedule {}\n!change_mine {"changes":[{"do":"confirm","seats":["$a"]}]}\nPress Apply to confirm it.`],
  [/needs? cover/i, () => `!open_covers {}\nThat's everyone who asked for cover.`],
  [/block tomorrow/i, () => `!change_mine {"changes":[{"do":"block_days","dates":["${tomorrow()}"]}]}\nPress Apply and tomorrow is blocked.\nNEXT: Show my availability | Free it again`],
  [/open the next set/i, () => `!find_sets {}\n!move_screen {"do":"open-set","set":"$c"}\nHere it is.`],
  [/show me approvals/i, () => `!move_screen {"do":"go","page":"approvals"}\nHere are your approvals.`],
  [/who(?:'s| is) free/i, () => `!find_sets {}\n!who_is_free {"set":"$c"}\nThose people can play.\nNEXT: Put someone in | Show me the set`],
  [/preview/i, () => `!move_screen {"do":"preview","from":"${day(0)}","to":"${day(28)}"}\n!move_screen {"do":"auto-schedule"}\nThe next four weeks are open for review.`],
];

/** The person's own words: the app puts what it knows in front of them. */
const wordsOf = (message) => message.content.split("# Their message\n").pop().trim();

/** A message as rounds of calls and a reply. */
function scriptOf(words) {
  const phrase = PHRASES.find(([when]) => when.test(words));
  const lines = (words.includes("!") || !phrase ? words : phrase[1]()).split("\n");
  const rounds = [];
  for (const line of lines) {
    if (line.startsWith("!")) rounds.push([line.slice(1)]);
    if (line.startsWith("&")) rounds.at(-1)?.push(line.slice(1));
  }
  const reply = lines.filter((l) => !/^[!&]/.test(l)).join("\n");
  return { rounds, reply: rounds.length > 0 || phrase ? reply : `You said: ${reply}` };
}

/** "$c" and "$Kate" as the short names the conversation uses for them. */
function filledIn(args, messages) {
  const latest = messages.at(-1).content;
  const all = messages.map((m) => m.content).join("\n");
  return args.replace(/\$([A-Za-z]+(?: [A-Z]\w*)?)/g, (whole, name) => {
    const found =
      name.length === 1
        ? latest.match(new RegExp(`\\b${name}\\d+\\b`))?.[0]
        : all.match(new RegExp(`\\b([a-z]\\d+)(?: \\|)? ${name}`))?.[1];
    return found ?? whole;
  });
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Answer one request the way a real service would, a few letters at a time. */
async function answer(body, res) {
  const { messages } = body;
  // What the app just told it, which is the only place to read a tool's answer.
  const since = messages.findLastIndex((m) => m.role === "assistant") + 1;
  for (const m of messages.slice(since)) console.log(`--- ${m.role}\n${m.content}`);
  const asked = messages.findLastIndex((m) => m.role === "user");
  const words = wordsOf(messages[asked]);
  if (words === "break") return void res.writeHead(500).end();
  if (words === "busy") return void res.writeHead(429).end();
  // Auto schedule asks once and wants JSON: the draft can stay as it is.
  if (!body.stream) {
    const content = JSON.stringify({ changes: [], notes: [], summary: "Nothing to change." });
    return void res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }));
  }

  const done = messages.slice(asked).filter((m) => m.role === "assistant").length;
  const { rounds, reply } = scriptOf(words);
  const calls = body.tool_choice === "none" ? [] : (rounds[done] ?? []);

  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason = null) =>
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  const end = (reason) => {
    send({}, reason);
    const usage = { prompt_tokens: Math.round(JSON.stringify(messages).length / 4), completion_tokens: 50 };
    res.end(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
  };
  /** Stream some text in pieces of a few letters. */
  const pieces = async (text, put) => {
    for (const piece of text.match(/[\s\S]{1,7}/g) ?? []) {
      if (res.destroyed) return;
      put(piece);
      await pause(8);
    }
  };

  if (words === "think slowly") await pause(8000);
  if (words === "decline") return end("content_filter");
  if (words === "stop halfway") {
    await pieces("I was about to say", (content) => send({ content }));
    return end("length");
  }
  for (const [index, call] of calls.entries()) {
    const [, name, args] = call.match(/^(\w+)\s*(.*)$/);
    send({ tool_calls: [{ index, id: `call_${done}_${index}`, type: "function", function: { name, arguments: "" } }] });
    await pieces(filledIn(args, messages), (text) =>
      send({ tool_calls: [{ index, function: { arguments: text } }] })
    );
  }
  if (calls.length > 0) return end("tool_calls");
  await pieces(reply, (content) => send({ content }));
  end("stop");
}

createServer(async (req, res) => {
  let raw = "";
  for await (const piece of req) raw += piece;
  await answer(JSON.parse(raw), res);
}).listen(PORT, () => console.log(`Fake AI on http://localhost:${PORT}/v1`));
