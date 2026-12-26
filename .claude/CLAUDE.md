# Worship Scheduler — context for Claude

Web app to schedule worship teams, request set swaps, track availability, and
auto-generate rosters.

**Stack:** Next.js 16 (App Router) · React 19 · TypeScript 6 · Tailwind v4
(`@tailwindcss/postcss`; class-based dark mode — `darkMode: "class"`, `.dark`
toggled on `<html>`) · NextAuth 4 (credentials + bcryptjs; optional Google
OAuth, env-gated) · Prisma 7 (`prisma-client` generator → `lib/generated/prisma`,
via driver adapter `@prisma/adapter-pg`) · PostgreSQL · Vitest (unit) ·
Playwright (e2e) · Docker.

## Layout

- `app/` — App Router pages: home dashboard (`page.tsx`), `calendar`, `set-manager`,
  `schedule`, `create` (admin), `users` (admin team management — grant/revoke admin,
  edit instruments), `profile`, `login`, plus `api/**` route handlers.
  `layout.tsx` holds the pre-hydration theme script; `loading.tsx` renders the
  splash; `providers.tsx` wraps NextAuth + theme.
- `components/` — `Navbar.tsx`, `Logo.tsx` (the "tw" monogram), modals,
  and `components/common/` reusable primitives.
- `lib/` — pure logic: `scheduler.ts` (greedy roster fill, unit-tested),
  `auth.ts`, `dates.ts`, `ics.ts`, `stats.ts`, `theme.ts`, `setStatus.ts`
  (set → empty/confirmed/unconfirmed/cover), `guestTeams.ts` (another team
  lending people to one set), `constants.ts` (`SLOT_CAPACITIES`
  = team shape; `resolveCapacities` is THE way to read a set's shape),
  `api.ts` (`fetchJsonArray` client helper), `types.ts` (`Api*` server shapes
  and `Staged*` create-flow shapes). `prisma.ts` wraps the generated client
  (`lib/generated/prisma`, gitignored); always import from `@/lib/prisma`.
- `prisma/` — `schema.prisma` + `seed.ts` + `migrations/` (SQL history,
  applied via `prisma migrate deploy`). A `Set` has `Assignment`s; each
  assignment = one `User` in one role slot, and one user may fill several roles
  on a set (unique key = `setId + userId + role`). `seed.ts` wipes and reseeds
  demo data (`password123`) — dev/test only, and it enforces that itself: it
  refuses a non-local host, a `*prod*` db name, or `NODE_ENV=production`
  (`SEED_FORCE=1` overrides). It is never run automatically — `--profile dev up`
  does not seed, so it can't erase your dev data; run `npm run db:seed` when you
  want demo data or a clean slate.
- `tests/unit/` (vitest, lib logic only) · `tests/e2e/` (playwright).

## Commands (need node 20; on this machine node runs inside Docker)

- Dev: `docker compose --profile dev up` → http://localhost:3000
- Unit: `npm run test:unit` · E2E: `npm run test:e2e` (needs test db up)
- All tests in a container: `docker compose --profile test up --abort-on-container-exit`
- `npm run typecheck` · `npm run db:push` · `npm run db:seed`
- Deploy: Vercel (app) + Neon (Postgres), free tier — see `DEPLOY.md`. The
  `build` script runs `prisma generate` first (the client is gitignored).
  `npm run db:migrate:deploy:prod` applies committed migrations to a prod DB
  from ambient env (generate new ones locally with `prisma migrate dev`).

## Conventions

- **One `docker-compose.yml`**, selected by `--profile dev|test|prod`.
  Services are named `worship-scheduler-{dev,test,prod}` + `db-{dev,test,prod}`.
  The `test` profile's app service runs unit **and** e2e then exits with the
  test code. Compose sets `DATABASE_URL` to the in-network db; `dotenv`/`dotenv-cli`
  don't override existing env, so that wins over the `env/*.env` file value.
- **Env files:** real values in gitignored `env/` (`dev.env`/`test.env`/`prod.env`).
- **Theme:** `lib/theme.ts` is the single source of truth for the
  light/dark/**system** modes; the inline script in `app/layout.tsx` mirrors
  its resolve logic to avoid a flash. Keep them in sync.
- **Loaders:** `RotalySpinner` (the wordmark's wheel turning in quarter
  steps: `look="brand"` ink with the coloured quarter in the org's accent
  (`accent`, `wheelAccent`; amber when no org is known) for a full screen,
  drawn oversized so it stays sharp while turning (`.wheel-sharp`),
  `look="tint"` in the
  text colour for inline; the pull-to-refresh mark is one), `LoadingDots`
  (3 jumping dots for in-place refreshes — keep content mounted so data
  doesn't flash), `LoadingScreen` (full-screen splash;
  its `LOADER` constant picks the look: `"tapestry"`, the pre-wheel equalizer
  splash in `TapestryLoadingScreen`, is back for now, Dylan 2026-12-26;
  `"wheel"` is the org's own icon
  breathing if it picked one, else the wheel turning, then the active org's
  name (its chosen app name, else the org's own; never the product's), with NO
  line under it, remembered per device with the accent and cleared on sign
  out. `Org.loadingMessage` is still a column and the API still reads and
  writes it for older iPhone builds, but nothing shows it and Customize no
  longer offers it). Custom
  keyframes (`jump`, `wheel`, …) live in `tailwind.config.ts`. The iPhone app
  has the same wheel: every `ProgressView()` is it (`RotalyProgressStyle`),
  and `RotalyLoader` is the full-screen one.
- **Branding:** the web's name for the product is `APP_NAME` in `lib/brand.ts`,
  the ONLY place it is spelled (pinned by `tests/unit/orgBranding.test.ts`).
  It is **TapWorship** until a new name is chosen (Dylan 2026-12-26: Rotaly
  clashes with another rota app, so prod never takes that name). A rename =
  that line, the image `Logo.tsx` imports, and `BRAND_MARK_PATH`/`BRAND_MARK_BG`
  in `lib/brandMark.ts` (favicon, apple icon). Both read
  `assets/tw-logo-master.png` today; `Wordmark.tsx` draws the name as text.
  The wheel stays as the loading spinner and as four optional icons an org or
  member can pick ("Wheel …", artwork in `assets/rotaly/`;
  `lib/orgBranding.ts` APP_ICONS ⇄ `Branding.icons` ⇄ `ios/project.yml`). The
  iPhone app still says Rotaly: it changes with the next build.
- Prefer extending `components/common/` over one-off styling. API routes
  check the session; admin routes re-check `isAdmin` against the db.
- **Commit messages:** a succinct one-line subject, then a blank line, then a
  short bulleted body — one bullet per change, each naming the key files or
  areas touched. Keep it tight; no prose paragraphs. Example:
  ```
  Schedule drafts, Slack account sync, guided schedule tour

  - Save/restore staged auto-generate plans as drafts (DraftsModal, lib/drafts.ts)
  - Sync org member Slack IDs by email lookup (SlackSyncModal, slack/sync API)
  - First-run guided tour + help modal for the schedule flow
  ```

## Gotchas

- Timezones: recurring times are interpreted in the server `TZ` (env files,
  default `America/Los_Angeles`). Keep app + db containers on the same TZ. In
  serverless prod (Vercel) the default is UTC and `TZ` is a RESERVED env var —
  set `APP_TZ` instead; `instrumentation.ts` pins `process.env.TZ` from it at
  server startup (falls back to America/Los_Angeles).
  **The browser needs it too:** `isUserAvailable` compares a set's weekday and
  hour against blocks stored as "weekday + minutes from midnight", so it reads
  the set on the APP's clock (`lib/appTz.ts` → `lib/dates.ts zonedParts`), not
  the runtime's. Set **`NEXT_PUBLIC_APP_TZ`** (same value as `APP_TZ`; inlined
  at build) or an admin in another zone sees availability judged in LA while
  their screen shows their own time. DISPLAY is still browser-local — a
  Friday-evening set genuinely renders as Saturday morning for a UTC+8 admin;
  pinning the whole client to `APP_TZ` is the outstanding fix.
- Playwright `global-setup.ts` force-resets + reseeds the test db every run.
- We use proxy.ts instead of middleware.ts in this version of nextAuth.
