# Worship Scheduler

Schedule worship teams, request set swaps, track availability, and
auto-generate rosters.

**Stack:** Next.js (App Router) · React · TypeScript · Tailwind ·
NextAuth (username/password) · Prisma · PostgreSQL · Docker ·
Vitest (unit) · Playwright (e2e)

## Quick start (dev)

```bash
# 1. Env files live in the gitignored env/ folder: env/dev.env,
#    env/test.env, env/prod.env (already present on this machine).

# 2. Everything in docker (db + app with hot reload):
docker compose --profile dev up
# → http://localhost:3000

# 3. First run only — load the demo data (see "Seeding" below):
docker compose exec worship-scheduler-dev npm run db:seed

# — OR — db in docker, app on your host (needs node 20):
docker compose --profile dev up -d db-dev
npm install
npm run db:push && npm run db:seed
npm run dev
```

### Seeding / resetting the dev database

`docker compose --profile dev up` **never seeds**. It syncs the schema and
starts the server, and leaves whatever is in your database alone — so bringing
the dev environment down and up keeps the orgs, sets and people you were
working with.

Seeding is one command, and you run it when you want it:

```bash
# Wipe the dev database and reload the demo data (orgs, users, teams, sets):
docker compose exec worship-scheduler-dev npm run db:seed

# (Running the app on your host instead of in docker? Just `npm run db:seed`.)
```

> ⚠️ `npm run db:seed` **deletes every row first** — that's how you get a clean
> slate. Anything you created in dev is gone. There's no confirmation prompt,
> so don't reach for it out of habit.
>
> It protects itself against the worst accident: `prisma/seed.ts` refuses to
> run unless the target is plainly a local dev/test database. A remote host, a
> database whose name contains `prod`, or `NODE_ENV=production` each stop it
> before a single row is deleted. (`SEED_FORCE=1` overrides that — it exists
> for deliberately reseeding a remote *dev* branch, and is never right for
> production.)

If `db-dev` exits with a PostgreSQL 18 message about existing data in
`/var/lib/postgresql/data`, reset only the local dev database volume and
start again:

```bash
docker compose --profile dev down
docker volume rm worship-scheduler_dev-db-data
docker compose --profile dev up
```

**Seeded logins** (all passwords `password123`): `admin` (site admin),
`bob` (drums), `kate` (drums), `carol` (keys/vocals), `dave` (bass),
`erin`, `frank`, `grace`, `henry`, `ivy`, `jack`. See `prisma/seed.ts`.

## Local Docker profiles

One `docker-compose.yml`, selected by `--profile`. Services are named per
type (`worship-scheduler-dev` / `-test` / `-prod`) so `docker ps` is legible.
These are the profiles you run **on your own machine** — the hosted
`staging`/`prod` deployments (below) live on Vercel + Neon, not Docker.

| Profile | DB service | DB port | App port | Notes                                 |
| ------- | ---------- | ------- | -------- | ------------------------------------- |
| `dev`   | `db-dev`   | 5432    | 3000     | hot reload; seed by hand (`db:seed`)  |
| `test`  | `db-test`  | 5433    | 3100     | tmpfs db, runs unit + e2e             |
| `prod`  | `db-prod`  | —       | 3000     | built image, exercises `env/prod.env` |

```bash
docker compose --profile dev up            # dev db + hot-reload app
docker compose --profile prod up -d --build # built image + db (local prod smoke test)
```

The `prod` profile lets you run the production build locally against
`env/prod.env` — handy for smoke-testing the built image before pushing, but
**real** production is the Vercel deployment described below.

## Testing

```bash
# Everything (unit + e2e) in one container; exit code is the test result:
docker compose --profile test up --abort-on-container-exit

# — OR — on your host:
npm run test:unit                          # pure logic in lib/ (no db)
docker compose --profile test up -d db-test
npx playwright install chromium            # first time only
npm run test:e2e                           # boots the app, needs the test db
```

`npm run test:e2e` serves the app with `next dev`. CI serves a production
build instead, which is closer to what users run and never compiles a route
mid-test; to reproduce a CI run locally:

```bash
npm run e2e:build && E2E_PROD=1 npm run test:e2e
```

Playwright's global setup (`tests/e2e/global-setup.ts`) force-resets and
reseeds the test database before every run, so e2e runs are deterministic
and never touch dev data.

## Environments & deployment

Three environments, promoted left-to-right. **dev** is local; **staging** and
**prod** are two separate Vercel deployments (each with its own Neon Postgres),
wired to git branches:

```text
 dev branch ──PR──▶ staging branch ──PR──▶ main branch
 (local only,      (Vercel: staging       (Vercel: production
  no auto-deploy)   deployment + db)        deployment + db)
```

| Env         | Where it runs        | Database                    | Deployed from                  |
| ----------- | -------------------- | --------------------------- | ------------------------------ |
| **dev**     | your machine         | local Postgres, seeded demo | nowhere — run it yourself      |
| **staging** | Vercel               | Neon (staging project)      | pushes to the `staging` branch |
| **prod**    | Vercel               | Neon (production project)   | pushes to the `main` branch    |

- **dev** — hack + `npm run dev` / `docker compose --profile dev up`. Seeded
  demo data, throwaway secrets, Slack in dry-run.
- **staging** — a production-like Vercel deployment for testing a change on
  real infra before it goes live. Its own Neon db (never point it at prod's)
  and its own env vars, set in the Vercel dashboard.
- **prod** — the live app (`main` → Vercel + the production Neon db).

The `dev` branch has Vercel auto-deploys **disabled** (`vercel.json`); it's a
local integration branch. Only `staging` and `main` deploy.

### Environment variables

`dev` reads `env/dev.env` (gitignored). `staging` and `prod` have **no local
env file** — set their variables in the Vercel dashboard per deployment
(`env/prod.env` mirrors the prod values for local `--profile prod` runs).

| Variable | dev (`env/dev.env`) | staging (Vercel) | prod (Vercel) |
| --- | --- | --- | --- |
| `DATABASE_URL` | `postgresql://…@localhost:5432/worship_dev`¹ | Neon **pooled** URL (staging db) | Neon **pooled** URL (prod db) |
| `NEXTAUTH_URL` | `http://localhost:3000` | `https://<staging>.vercel.app` | your prod URL, e.g. `https://tapworship.com` |
| `NEXTAUTH_SECRET` | any throwaway string | `openssl rand -base64 32` (unique) | `openssl rand -base64 32` (unique, ≠ staging) |
| `ORG_KEYS` | demo keys (`Name:key,…`) | staging keys | **real** join keys — treat like passwords |
| `TZ` | `America/Los_Angeles` | same | same (Vercel defaults to UTC — set it!) |
| `SEED_ADMIN_USERNAME` / `_PASSWORD` | used by `npm run db:seed` | — (don't seed) | — (**never** seed prod) |
| `SLACK_DRY_RUN` | `1` (log, never send) | `1` (optional) | unset (send for real) |
| `GOOGLE_CLIENT_ID` / `_SECRET` | optional² | optional² | optional² (also offers Google Calendar⁷) |
| `GOOGLE_IOS_CLIENT_ID` | optional⁸ | optional⁸ | set to offer Google sign-in in the iOS app⁸ |
| `APPLE_BUNDLE_ID` | optional⁸ | optional⁸ | the iOS app's bundle id, to offer Sign in with Apple⁸ |
| `APNS_KEY_ID` / `APNS_TEAM_ID` / `APNS_PRIVATE_KEY` | optional⁹ | optional⁹ | set to send iPhone push notifications⁹ |
| `APNS_BUNDLE_ID` | optional⁹ | optional⁹ | defaults to `com.tapworship.app`⁹ |
| `GOOGLE_CALENDAR_REDIRECT_URI` | only if not `<NEXTAUTH_URL>/api/google-calendar/callback`⁷ | unset | unset |
| `GOOGLE_CALENDAR_WEBHOOK_URL` | your HTTPS tunnel's `…/api/google-calendar/webhook`⁷ | unset | unset |
| `ANTHROPIC_API_KEY` | optional¹⁰ | optional¹⁰ | set to turn on AI with Claude¹⁰ |
| `AI_BASE_URL` / `AI_API_KEY` / `AI_PROVIDER_NAME` | optional¹⁰ | optional¹⁰ | set to use another AI instead¹⁰ |
| `AI_MODEL` | optional¹⁰ | optional¹⁰ | default `claude-opus-5-6`; required with `AI_BASE_URL`¹⁰ |
| `AI_DAILY_LIMIT` | optional¹⁰ | optional¹⁰ | schedules per org per day, default `30`¹⁰ |
| `AI_CHAT_MODEL` | optional¹⁰ | optional¹⁰ | the assistant's own model¹⁰ |
| `AI_CHAT_DAILY_LIMIT` / `AI_CHAT_PERSON_DAILY_LIMIT` | optional¹⁰ | optional¹⁰ | assistant messages per org and per person per day, default `100` and `30`¹⁰ |
| `SLACK_CLIENT_ID` / `_SECRET` | optional³ | optional³ | set to enable Slack³ |
| `SPOTIFY_CLIENT_ID` / `_SECRET` | optional⁵ | optional⁵ | set to enable playlists⁵ |
| `SPOTIFY_DRY_RUN` | `1` (fake playlists) | `1` (optional) | unset (create for real) |
| `CRON_SECRET` | optional⁶ | `openssl rand -base64 24` (unique) | `openssl rand -base64 24` (unique, ≠ staging)⁶ |
| `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL` | optional⁸ | optional⁸ | the address on /privacy + /terms⁸ |
| `NEXT_PUBLIC_CONTACT_EMAIL` | optional⁹ | optional⁹ | the address on the home page⁹ |
| `SUPERADMIN_EMAILS` | your email | your email | your email (create orgs, rotate keys)⁴ |
| `POSTGRES_USER` / `_PASSWORD` / `_DB` | local Docker db creds | n/a (managed by Neon) | n/a (managed by Neon) |

¹ Inside `docker compose` the compose file overrides the host `localhost` → the
in-network service name (`db`), so the same file works host-side and in-container.
² Set **both** to enable "Continue with Google". Google/Slack OAuth need a stable
public HTTPS URL, so they only work on staging/prod, not `localhost`.
³ Slack is now a **per-org integration**, not a login method. `CLIENT_ID/SECRET`
identify one distributed Slack app; each org installs the bot to its own
workspace (org settings → "Connect to Slack"), which stores that workspace's bot
token (encrypted) + members' per-org Slack ids on the `Org`/`OrgMembership` rows.
There's no global `SLACK_BOT_TOKEN` for sending anymore. `SLACK_DRY_RUN=1` still
logs instead of sending. Redirect URLs: `…/api/slack/{install,connect}/callback`.
⁴ Comma-separated allowlist of platform super-admins (see the "Platform admin"
menu → `/platform`). Env-only (bootstrap); everything else is managed in-app.
⁵ Spotify is a **per-org integration** too — see [Spotify playlists](#spotify-playlists).
`CLIENT_ID/SECRET` identify one Spotify app; each org connects one shared church
account, whose refresh token is stored encrypted on the `Org` row. Redirect URI:
`…/api/spotify/callback` (override with `SPOTIFY_REDIRECT_URI`). `SPOTIFY_DRY_RUN=1`
stamps placeholder playlists instead of calling the API.
⁸ The address shown on the public `/privacy` and `/terms` pages (the two pages
readable without signing in, linked from the sign-in screen — Google's OAuth
verification asks for both URLs and fetches them with no account). It must be a
mailbox someone actually reads, since it's where deletion requests go; unset it
falls back to `privacy@tapworship.com`. Inlined at build, so a change needs a
redeploy. Wording lives in `lib/legal.ts` + `app/{privacy,terms}/page.tsx`.

⁹ The address the public home page (`app/page.tsx`) asks people to write to so
their organization can be set up — deliberately a different mailbox from ⁸,
which is quoted in the privacy policy as where deletion requests go. Shown as
selectable text beside a copy button; unset it falls back to the maintainer's
own address in `lib/legal.ts`. Inlined at build, so a change needs a redeploy.

⁷ Google Calendar is a **per-org integration** riding on the same Google OAuth
client as "Continue with Google" — see [Google Calendar](#google-calendar).
With that client set, org admins see a *Connect Google Calendar* button in Org
settings; nothing changes for an org until one of them connects.
Each org connects one Google account (Org settings → *Connect Google
Calendar*); its refresh token is stored encrypted on the `Org` row. Redirect
URI: `…/api/google-calendar/callback`. RSVPs come back through Google's push
channel at `…/api/google-calendar/webhook`, which must be public HTTPS, so on
`localhost` set `GOOGLE_CALENDAR_WEBHOOK_URL` to a tunnel (or skip write-back).

⁸ **iOS app sign-in** (`ios/`, `POST /api/mobile/session/social`). The app
sends the provider's ID token and the server checks it is addressed to OUR
app, so each needs that app's identity here. `GOOGLE_IOS_CLIENT_ID` is the
**iOS** OAuth client (Google Cloud → Credentials → Create OAuth client ID →
iOS, with the app's bundle id; a different client from the web's
`GOOGLE_CLIENT_ID`), and the same id goes in `ios/App/AppConfig.swift`.
`APPLE_BUNDLE_ID` is the app's bundle id, with Sign in with Apple ticked on it
in the Apple Developer portal. Comma-separate several (a debug and a release
build). Unset = that button's requests are refused with a 503.

¹⁰ See [AI scheduling](#ai-scheduling). Unset = no AI anywhere in the app.

⁹ **iPhone push notifications** (`lib/push`). Every personal bot DM (cover,
swap, roster, availability request, approval) is also pushed to the person's
iPhone, even in an org with no Slack, under the same Org settings →
Notifications switches plus the person's own switches in the app (Account →
Notifications, `User.pushPrefs`). The app registers its device token at
`POST /api/mobile/push` (`push_devices` table). Sending needs an APNs auth
key from the Apple Developer account (Keys → Apple Push Notifications
service; one team key serves every app): its Key ID, the Team ID, and the
`.p8` file's contents as `APNS_PRIVATE_KEY` (newlines may be written `\n`).
Unset = nothing is pushed; registration still works. Sandbox tokens (Xcode
builds) and production tokens (TestFlight / App Store) go to Apple's matching
hosts automatically. The daily summary is not pushed.

### Deploying (Vercel + Neon, free tier)

First-time setup for a Vercel deployment (do this once per env — staging and
prod are two separate Vercel projects/deployments):

1. **Neon** — create a project and copy the **pooled** connection string (host
   contains `-pooler`) for `DATABASE_URL`. Keep the **direct** (non-pooled) URL
   for migrations.
2. **Vercel** — import the repo (Next.js auto-detected; the `build` script
   already runs `prisma generate`). Add the env vars from the table above.
   Point the deployment at the right branch (`staging` or `main`).
   > `NEXTAUTH_URL` is chicken-and-egg: deploy once to learn the URL, set it,
   > redeploy — or set a custom domain first.
3. **Create the tables (one-time)** — run the committed migrations against the
   new db using its **direct** URL:

   ```bash
   DATABASE_URL="<neon-direct-url>" npm run db:migrate:deploy:prod
   ```

   > ⚠️ Never run `npm run db:seed` against staging/prod — it wipes all data and
   > creates demo users with the password `password123`.
4. **Bootstrap the first admin** — admin is per-org (`org_memberships.isAdmin`),
   and the in-app grant needs an existing admin, so seed the first one by hand:
   sign up in the deployed app, join your org with its `ORG_KEYS` key, then in
   Neon's SQL editor:

   ```sql
   UPDATE org_memberships SET "isAdmin" = true
   WHERE "userId" = (SELECT id FROM users WHERE username = '<your-username>');
   ```

   Log out/in — you can now grant others from the app's Team tab.

**Ongoing deploys:** every push to `staging` / `main` triggers an automatic
Vercel build + deploy. When you change `prisma/schema.prisma`, generate the
migration locally (`npx prisma migrate dev --name <desc>`), commit
`prisma/migrations/`, then re-run the step-3 command against the target db —
**Vercel's build does not touch the schema.**

**Gotchas:** use the **pooled** URL for the app at runtime but the **direct**
URL for `migrate deploy`; always set `TZ` on Vercel (its runtime defaults to
UTC and recurring set times would silently shift); Vercel Hobby is
non-commercial/single-developer (Pro at $20/mo removes the ambiguity); keep
`regions` in `vercel.json` the same place as the Neon project (`pdx1` =
`aws-us-west-2`, Oregon) — every query a page makes pays the distance.

⁶ Guards the daily cron (`/api/cron/daily`), which has no session to
check — Vercel authenticates itself by sending `Authorization: Bearer
<CRON_SECRET>` on every job it fires from `vercel.json`. **The check is skipped
entirely when the variable is unset**, so a missing value in the Vercel
dashboard leaves the endpoint publicly callable (anyone could trigger Slack
group-chat creation). Locally it's fine to leave unset so you can curl the route
directly. Changing it takes effect on the next deploy.

## How it fits together

- **Data model** — `prisma/schema.prisma`. A `Set` (time + duration) has
  `Assignment`s; each assignment is one `User` in one role slot. Team
  shape (4 vocals, 1 worship leader, 2 keys, …) lives in
  `lib/constants.ts` → `SLOT_CAPACITIES`.
- **Assignment lifecycle** — `PENDING` (auto-scheduled, needs confirm) →
  `CONFIRMED`, or `SWAP_REQUESTED` → taken by a same-instrument user →
  back to `PENDING` under the new user.
- **Scheduling algorithm** — `lib/scheduler.ts`. Pure function: greedy
  fill, scarce roles first, load-balanced by assignment count,
  deterministic tie-breaks. Unit-tested in `tests/unit/scheduler.test.ts`.
- **API routes** — `app/api/**`. Every route checks the session; admin
  routes re-check `isAdmin` against the db.
- **UI building blocks** — `components/common/` (Button, Modal, Input,
  Select, Checkbox, Badge, Card, Dropdown, and three loaders: `Spinner`,
  `LoadingDots` for in-place refreshes that must not blank out content,
  `LoadingScreen` for the full-screen boot splash — also wired into
  `app/loading.tsx` for route Suspense). Prefer extending these over
  one-off styling.
- **Theme** — three modes (light / dark / system) cycled by the Navbar
  button; logic in `lib/theme.ts`, applied flash-free by the inline script
  in `app/layout.tsx`. `system` follows the OS preference live.
- **Branding** — the "tw" mark. `assets/tw-logo-master.png` is the 3000px
  master (never served); `public/tw-logo.png` is what `components/Logo.tsx`
  draws in the Navbar, and `app/icon.png` / `app/apple-icon.png` are the
  favicon and home-screen icon.
- **Auth** — `lib/auth.ts` (NextAuth credentials + bcrypt). Pages are
  gated by `proxy.ts`; API routes return JSON 401s.

## AI scheduling

Optional. With an AI connected, **Auto schedule** has it look over the plan the
scheduling rules just drafted and improve it. With none connected, nothing is
sent anywhere, no AI wording or icon shows, there is no assistant, and Auto
schedule works on the rules alone.

**What an admin sees**

- A sparkle on the Generate and Auto schedule buttons.
- **Your own words**, a kind in Org settings → Scheduling rules → Add rule: any
  sentence ("keep new singers with an experienced leader"), Required or
  Preference like every other rule, with the same sparkle in front.
- **What AI considered**, a panel on the preview: each seat it changed, what it
  compromised on, and what it couldn't do.
- Skip, while it works, to keep the rules' draft.

**How it works**

1. `buildSchedule` (`lib/scheduler.ts`) drafts the plan from the rules.
2. `POST /api/admin/ai-schedule` reads the people, availability, bookings and
   rules from the database and asks the AI for *changes* to that draft
   (`lib/aiSchedule.ts`).
3. Every change is checked in code. One that moves a locked person, seats
   someone who is busy or doesn't play that role, or adds a break of a required
   rule is dropped and listed in the panel. A rule in someone's own words can't
   be checked by code, so the AI is told to keep it and to say when it couldn't.
4. Nothing is saved until the admin applies the preview. If the AI fails, the
   rules' draft stays and a message says why.

**The assistant.** A chat that anyone signed in can open: on a computer, the
sparkle in the corner or Ctrl+/ (⌘/ on a Mac). It can do three kinds of
thing, and the line between them is the point:

- **Look things up:** sets, people, who's free, their own schedule and
  availability, and for admins approvals, who has answered and what changed.
  It reads as the person asking, so it never knows more than they could find in
  the app.
- **Move the screen:** open a page or a set, change the month, filter, open the
  schedule review. This happens at once, since nothing is saved.
- **Suggest changes:** each one is checked against the database and shown as a
  card in our own words, with a warning when someone is busy, a rule would break
  or people will be messaged. Nothing changes until they press Apply, and it
  then goes through the same routes as the app's own buttons. It can't grant
  admin access.

`POST /api/assistant` streams the answer (`lib/assistant/protocol.ts` is the
format) and writes nothing. The AI looks things up in rounds, at most 8 a message
(`lib/assistant/run.ts`). A new lookup, move or change is one entry in
`lib/assistant/tools.ts`.

To try it with no key, `tests/fake-ai.mjs` stands in for an AI service and follows
a script:

```bash
node tests/fake-ai.mjs 3299
AI_BASE_URL=http://localhost:3299/v1 AI_MODEL=fake npm run dev
```

**What is sent.** For Auto schedule: names, roles, whether each person is free on
each date (never why), the dates they already serve, and the rules. For the
assistant: the messages typed to it, a few lines about the page that's open, and
what it looks up to answer, which can be names, teams, roles, sets with their
songs and practices, who has confirmed or needs cover, and the person's own
availability. Never emails, passwords, set notes or the reasons people give.
`/privacy` says so and names the provider in use.

**Choosing the AI** (`lib/aiProviders.ts`). Set these on the server and redeploy.

*Claude, the default:* a key from the Claude Console (platform.claude.com).

```bash
ANTHROPIC_API_KEY=...
AI_MODEL=claude-sonnet-5-6   # optional; default claude-opus-5-6
```

*Any other:* a service that speaks OpenAI's chat completions format. It needs
the URL and the model; `AI_API_KEY` can be left out for a local server.

```bash
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=...                 # the model's id, as that service spells it
AI_API_KEY=...
AI_PROVIDER_NAME=OpenAI      # what the privacy page calls it; default: the host
```

| Service | `AI_BASE_URL` |
| --- | --- |
| OpenAI | `https://api.openai.com/v1` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
| OpenRouter (many models, one key) | `https://openrouter.ai/api/v1` |
| Ollama (your own computer) | `http://localhost:11434/v1` |

`AI_BASE_URL` wins when a Claude key is set too, so switching back is removing
it. Set without `AI_MODEL`, AI is off rather than falling back to Claude. One
provider is used at a time. Before switching, read the new provider's terms on
training: the privacy page promises "no training" only for Anthropic. Smaller
models follow long rule lists less well; the checks in step 3 still hold, so a
weak answer means fewer useful changes, not a broken schedule.

**Cost and limits.** Calls bill the key's own account, so set a monthly spend
limit there. `AI_DAILY_LIMIT` caps schedules per org per day (default 30) and
`AI_CHAT_DAILY_LIMIT` caps assistant messages (default 100, everyone in the org
together) beside `AI_CHAT_PERSON_DAILY_LIMIT` for one person (default 30, and at
most 6 a minute); `0` pauses any of them. A message counts once however many
lookups it takes, and `lib/assistant/run.ts` bounds each one. It only helps with
the app and turns anything else down.
The assistant uses `AI_CHAT_MODEL`: by default `claude-haiku-5-5` with Claude,
and `AI_MODEL` with any other service, which has to support tool calling. The
`ai_runs` table records who asked, the model and the tokens of each run, never
the question or the answer.

## Google Calendar

Every upcoming set becomes an **event on a calendar in the Google account an
org admin connects** (ideally a shared church account), with everyone on its
roster invited by email. The
event's description carries what the Slack messages do — the roster by role,
the setlist, a link back to the set. **Accepting the invite confirms that seat
in the app**; declining (or "maybe") changes nothing, so the person still asks
for cover in the app. Code: `lib/googleCalendar.ts` (Google + db side),
`lib/calendarEvent.ts` (the pure rules, unit-tested), routes under
`app/api/google-calendar/**`.

**1. Google Cloud project** — use the project that already holds the
"Continue with Google" OAuth client (`GOOGLE_CLIENT_ID` / `_SECRET`):

- *APIs & Services → Library*: enable the **Google Calendar API**.
- *OAuth consent screen → Data access*: add the scopes
  `https://www.googleapis.com/auth/calendar.app.created` (create the app's own
  calendar), `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
  (list the account's calendars for the picker below) and
  `https://www.googleapis.com/auth/calendar.events` (put the sets' events on
  whichever calendar is picked, and watch it for RSVPs). For **Import from
  Google Calendar** (below) also add
  `https://www.googleapis.com/auth/calendar.events.readonly` (the member's own
  events) — the `calendarlist.readonly` scope above is shared with it, since
  the import reads every calendar the member owns, not just `primary`. Both events
  scopes are *sensitive*: while the app is in *Testing*, add each connecting
  account (including every member who imports) as a test user; publishing it
  for real use needs Google's verification.
- *Credentials → the OAuth client → Authorized redirect URIs*: add
  `https://<your-host>/api/google-calendar/callback` for each of staging and
  prod (and `http://localhost:3000/api/google-calendar/callback` for dev).

**1b. Publishing status** — the Calendar scopes are *sensitive*, so an app in
*Testing* lets only listed test users connect AND expires their refresh tokens
after 7 days (the org's connection silently stops syncing weekly). For real use,
*Audience → Publish app*. Unverified-but-published shows a "Google hasn't
verified this app" warning (Advanced → continue) and caps you at 100 accounts;
submitting for verification removes it, and Google asks for the app's home page,
a privacy policy URL and terms URL (ours are `/privacy` and `/terms` — public,
and linked from the sign-in page), the domain verified in Search Console, a
reason per scope, and a screen recording of the flow. Sensitive scopes get the
lighter review: no security audit.

**2. Env vars** — no new ones on staging/prod: Google Calendar is offered
wherever `GOOGLE_CLIENT_ID` / `_SECRET` (and `NEXTAUTH_URL`) are set, as an
admin-only *Connect Google Calendar* button in Org settings. Until an admin of
an org connects, that org makes no Google calls and nothing about it changes.
Without the id/secret there's no button at all, and every sync, the cron step
and the webhook return before touching the db. Locally, Google can't push to
`localhost`, so for RSVP write-back point a tunnel (e.g. `cloudflared`,
`ngrok`) at the app and set:

```
GOOGLE_CALENDAR_WEBHOOK_URL=https://<tunnel>/api/google-calendar/webhook
GOOGLE_CALENDAR_REDIRECT_URI=…   # only if it isn't <NEXTAUTH_URL>/api/google-calendar/callback
```

**3. Migration** — `prisma/migrations/20261021120000_google_calendar` adds the
`Org.googleCal*` columns (plus `googleCalendarName` and
`googleCalConnectedById`) and `Set.googleEventId`. Run
`prisma migrate deploy` on each database (staging, then prod) before the code
that reads them goes live.

**4. Connect an org** — as an org admin, **Org settings** (`/orgs`) → *Connect
Google Calendar*, sign in as the account to use, approve calendar access. The
app creates a calendar named "<Org> worship sets", opens a push channel on it,
and adds every upcoming set. Only admins see the row. It lists members with no
email on file (they get no invites until they add one on their Profile, which
sends their invites). *Disconnect* stops syncing; the calendar and its events
stay in the account.

**Choosing a calendar** — the admin who connected (and only them) gets a
*Calendar for sets* dropdown of the account's calendars they can write to.
Picking another moves every upcoming set there: the old events are cancelled
(guests are emailed) and re-created on the new calendar with fresh invites.
Other admins never see that list — `/api/google-calendar/calendars` refuses
them — only the chosen calendar's name and who connected it. A different admin
who reconnects becomes the one who can choose. An org connected before the
picker existed reconnects once to grant the list scope.

**How it stays in sync** — every route that changes a set calls
`syncSetsAfterResponse` (after the response, so Google's latency never sits on
a save): creating a set or applying a generated schedule, editing its time or
name, roster saves, removing a slot or a member, approved (or rejected) covers
and swaps, and setlist edits. A seat awaiting approval stays on the original
owner's invite until an admin approves the handoff. Deleting a set cancels its
event. Guests are emailed only when they're added or removed or the time moves;
a setlist edit updates the event quietly.

**How RSVPs come back** — Google pings `/api/google-calendar/webhook` whenever
the calendar changes; the app reads what changed (using the stored sync token)
and confirms each PENDING seat whose holder accepted, logging "Accepted the
Google Calendar invite" on the set's history. A ping carries no data and is
checked against a per-org HMAC token, so a forged one does nothing. Channels
last a week at most, so the **daily cron renews them** and reads changes once
in case a ping went missing.

Gotchas: invites go to `User.email`, matched case-insensitively — someone whose
calendar uses a different address than their profile won't be confirmed.
Deleting the invite instead of answering it sends nothing back. Like Spotify,
the refresh token is encrypted with a key derived from `NEXTAUTH_SECRET`, so
rotating that secret means every org must reconnect.

### Import from Google Calendar (members)

On /schedule, the selected request's card has **Import from Google Calendar**
whenever the OAuth client is configured. It opens a modal
(`components/GoogleImportModal.tsx`) with three steps: **pick** which of the
member's own calendars to read, **preview** what those would block in the same
week grid the page draws, then **import**. Nothing is written until they press
Import, every Google call puts a blocking indicator over the modal, and the
consent screen — the one step that must leave the page — returns to
`/schedule?gcalImport=connected`, which REOPENS the modal rather than importing
behind their back.

It reads the chosen calendars (read-only, never event titles) across that
request's window and writes a block for every busy time: timed events unless
marked *Free*, **all-day events as the whole day** (Free or not), cancelled and
declined events skipped, **overlaps merged per day** — two calendars holding
the same meeting, or a chain of back-to-back ones, is ONE block. The preview
runs the import's own code (`previewImport` beside `runImportFor`), so what it
shows is what lands. The week view merges overlapping imported blocks into one
column too (`lib/weekView.ts`), so even blocks from two different requests read
as one busy stretch rather than side-by-side lanes. Re-importing replaces only the blocks an earlier
import wrote for that request (`Unavailability.fromGoogle`); hand-made blocks
are never touched, and imported ones can be edited or deleted like any other.
The permission is asked for once: the first import shows Google's consent
screen, and its refresh token is kept encrypted on the person's row
(`User.googleImportRefreshToken`), so every later import runs with no Google
screen. A token they revoke in their Google account is forgotten and the next
import asks again. Google sign-in itself never asks for calendar access, so the
unverified-app warning a sensitive scope brings can't land on the login. It shares
`/api/google-calendar/callback` (told apart by its signed state), so there's no
extra redirect URI and no new env var; it does need the `calendar.events.readonly`
and `calendar.calendarlist.readonly` scopes above and migration
`20261022120000_unavailability_from_google`. The picker lists every calendar the member
owns or can edit (a work one, a family one), all ticked to begin with, and
leaves out ones they merely subscribe to — a holidays feed would otherwise
block whole days. A token remembered from
before the list scope was added can't list calendars, so the import sends that
person through consent once more rather than silently reading `primary` alone. The page
then opens the **Week** view (hours down, days across) to check the result.
Code: `lib/googleBusy.ts` (the rules, unit-tested), `lib/googleAvailability.ts`
(`listImportCalendars` / `previewImport` / `runImportFor`, one route each under
`app/api/google-calendar/import`), `components/GoogleImportModal.tsx`.

## Slack (future)

`User` already has `email` and `slackUserId` columns, editable on the
profile page. When you wire up Slack: match accounts by email or store
the Slack member ID directly, then DM users on PENDING assignments and
open swap requests. No schema changes should be needed.

## Spotify playlists

Each set can have a **setlist** (songs saved on the set), which becomes a
**collaborative Spotify playlist** — built automatically when the set's Slack
group chat is created (see step 6). Like Slack it's a per-org integration: one
Spotify app serves every org, and each org connects **one shared church
account** that owns all of its playlists, so making them collaborative lets the
whole team edit from a link. Code: `lib/spotify.ts`, routes under
`app/api/spotify/**` and `app/api/sets/[id]/spotify-playlist`.

**1. Create the Spotify app** — <https://developer.spotify.com/dashboard> →
*Create app*. Tick the **Web API** box. Copy the **Client ID** and **Client
secret**.

**2. Register the redirect URI** (must match byte-for-byte what the app sends):

| Where | Redirect URI |
| --- | --- |
| staging / prod | `https://<your-host>/api/spotify/callback` |
| local `npm run dev` | `http://127.0.0.1:3000/api/spotify/callback` |

Spotify no longer accepts `http://localhost` redirect URIs — only HTTPS or the
explicit loopback IP. So for local work set `SPOTIFY_REDIRECT_URI` to the
`127.0.0.1` form above (otherwise the app derives the URI from `NEXTAUTH_URL`,
which is `localhost`, and Spotify rejects it) and visit the app on
`http://127.0.0.1:3000` too.

**3. Allow the accounts that will connect** — a new app starts in
*Development mode*, which only lets **25 manually allowlisted users** authorize
it. Add each church account's Spotify email under the dashboard's *User
Management*, or request extended quota once you have more orgs than that.

**4. Set the env vars** (`env/*.env` locally, the Vercel dashboard for
staging/prod — see [Environment variables](#environment-variables)):

```
SPOTIFY_CLIENT_ID=…
SPOTIFY_CLIENT_SECRET=…
SPOTIFY_REDIRECT_URI=…   # only if it isn't <NEXTAUTH_URL>/api/spotify/callback
SPOTIFY_DRY_RUN=1        # dev/test only: fake the API, never in prod
```

Leave the id/secret unset to keep Spotify off entirely — nothing throws, the
connect route just reports "not configured" and the playlist actions stay
hidden.

**5. Connect an org** — as an admin of that org, go to **Org settings**
(`/orgs`) → *Connect to Spotify*, sign in as the shared church account, approve
the `playlist-modify-private` / `playlist-modify-public` scopes. The callback
stores that account's **refresh token, encrypted** on the `Org` row (plus its
display name, shown on the page) and short-lived access tokens are minted from
it per request. *Disconnect* clears all three.

**6. Use it** — open a set, add songs to its setlist, then hit **Slack Team**.
There's no separate playlist button: building the playlist rides along with
creating the set's Slack group chat (`lib/slack.ts`), which then posts the link
into that chat. Once it exists, the set modal shows *Open Spotify playlist ↗*.
`POST /api/sets/:id/spotify-playlist` re-syncs it on demand (any member of the
set's org) if you want to wire up your own trigger.

Each song is matched to the first Spotify search result for its title, and the
playlist is created **private + collaborative** (Spotify requires private for
collaborative) under the org's account. Re-syncing overwrites that same
playlist in place rather than making a new one, and its url is saved on the set.

Because the playlist follows the group chat, an org needs **both** Slack and
Spotify connected for the automatic path — Spotify alone still works through
the API route, and a Spotify failure never breaks the group chat.

Gotchas: the refresh token is encrypted with a key derived from
`NEXTAUTH_SECRET` (`lib/crypto.ts`), so **rotating that secret means every org
must reconnect**. First-search-result matching is approximate for worship songs
with many versions — the playlist is collaborative precisely so the worship
leader can fix it by hand.

## Personal access keys (Jarvis / MCP)

Anyone can make a **personal access key** on /profile → *Personal access keys*
so an assistant of their own (Jarvis) can read TapWorship as them. Same design
as vff-app's keys.

- A key looks like `tw_…`, is shown **once** when made, and only its SHA-256 is
  stored (`access_keys` table). Up to 5 live keys per person; revoke any time
  and it stops working on the next request.
- **Read-only by default.** It reads the person's own upcoming sets (with the
  roster, songs and practices), the next 30 days of their orgs' sets they can
  see, covers they could take, and their availability requests. Never anyone's
  email or availability.
- Ticking *Also let this key confirm my sets, ask for cover and take covers for
  me* when making it adds four writing tools. They call the app's own routes
  (`PATCH /api/assignments/[id]`, `POST /api/swaps/[id]/take`), so ownership,
  cover eligibility, history and Slack messages are unchanged. A key never
  reaches an admin route: `getSessionUser` doesn't read keys.
- Connect it as an MCP server at `https://<host>/api/mcp` with the header
  `Authorization: Bearer tw_…` (stateless Streamable HTTP, tools only), or read
  everything in one go from `GET /api/agent`.

No environment variables. The migration is `20261113000000_access_keys`.

## Timezones

Recurring times ("Monday 7pm") are interpreted in the server's `TZ`
(set in the env files, default `America/Los_Angeles`). Keep app and db
containers on the same TZ.
