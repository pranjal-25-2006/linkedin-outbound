# Foreword

A B2B LinkedIn outbound system: outreach campaigns, lead management, a shared inbox and sales analytics in one place. Full stack, in TypeScript, on Postgres ([Neon](https://neon.com)).

**[Try it live](https://foreword-outbound.vercel.app)**: pick a person and walk in, no password. The data is wiped and made again each day.

![Dashboard](docs/overview.png)

**Sending is simulated.** The people and companies are invented, and nothing reaches LinkedIn. Everything around that is real: the database, the scheduler, the limits, the API and the numbers. LinkedIn [restricts unapproved automation](https://www.linkedin.com/help/linkedin/answer/a1341387), so this project stops at a clean `Channel` interface instead of shipping a bot.

## Run it

Needs Node 22.18 or later.

```sh
npm install
npm run build
npm start        # http://localhost:8787
```

With no settings it uses an embedded Postgres in `./data`, so there is nothing to install. To use Neon, create a project there (one database for Foreword alone), copy its connection string into `.env`, and start with that file:

```sh
cp .env.example .env      # then set DATABASE_URL
npm run start:env
```

The first start creates the tables and the demo workspace.

| Demo account | Password | Can |
|---|---|---|
| `admin@foreword.example` | `demo-admin` | Everything |
| `rep@foreword.example` | `demo-rep` | Everything except limits, scoring, team, webhooks, change log and reset |

Press **Run 1 day** at the top to move the demo clock: invitations go out, people accept, replies arrive.

Other commands: `npm run dev` (API and client with reload), `npm test` (set `TEST_DATABASE_URL` to use a real server), `npm run typecheck`, `npm run build:demo` (see below). Settings are in `.env.example`. There is a `Dockerfile` too, which needs `DATABASE_URL`. No AI service or API key is used anywhere. The demo passwords are public, so set `DEMO=false` on anything reachable from the internet.

## What it does

- **Dashboard.** Six headline numbers against the period before, daily activity, the funnel from invitation to customer, what replies said, campaign performance, each sender's day and the money in the pipeline. Filter by period, campaign or sender.
- **Campaigns.** Sequences of profile views, likes, one invitation and follow-up messages, with waits, variables, live previews and two-version tests.
- **Leads.** Search, filters, CSV import with preview and duplicate checks, export, bulk actions, tags, a fit score that shows its working, and a do-not-contact list.
- **Inbox.** Replies from every sender, sorted by intent, with the lead's details beside the conversation, saved replies and meeting booking.
- **Pipeline.** Warm reply to won or lost, by drag or menu.
- **Analytics.** Funnel, weekly activity, and results by campaign, sender, industry and seniority, with a map of which groups accept.
- **Senders.** Daily and weekly limits, working hours, warm-up for new accounts.
- **Workspace.** Saved replies, team accounts, a change log, and signed webhooks that tell a CRM or automation tool about replies and deals.
- **Find anything** with Ctrl or ⌘ + K.

![Campaign](docs/campaign.png)
![Inbox](docs/inbox.png)
![Analytics](docs/analytics.png)

## How it is built

```
server/
  world.ts       the outreach rules, in memory: what is due, within which limits, and what came back
  engine.ts      loads the world, runs it and saves it, in one transaction
  channel.ts     the interface to the outside, and the simulated version of it
  app.ts         REST API (Hono, validated with Zod)
  auth.ts        accounts, sessions, roles
  campaigns.ts leads.ts analytics.ts   queries and rules per area
  webhooks.ts    delivery to other systems; post.ts makes the call and refuses private addresses
  domain/        pure functions: scoring, reply triage, templates, CSV, statistics
  db.ts          schema and query helpers; db.pg.ts connects to Neon, db.pglite.ts to embedded Postgres
web/             React client
```

Decisions worth a look:

- **Few round trips.** The database is across a network, so the engine doesn't query lead by lead. It reads what it needs, applies the rules in memory and writes the changes in bulk. Three days of sending take 21 statements, however many leads move.
- **Safe to run twice.** Runs and edits take one advisory lock per workspace inside their transaction. Two servers ticking at once do the work once, and a failed run leaves nothing half done. It works through Neon's connection pooler.
- **Limits belong to people, not campaigns.** The engine works hour by hour, spreads what is left of the daily allowance over the working day, and counts the weekly allowance over a rolling seven days. After downtime a live server carries on from now instead of sending its backlog in a burst.
- **One live sequence per lead**, enforced by a partial unique index and not only by code.
- **A reply stops the sequence.** An out-of-office answer only delays it by a week. An opt-out puts the person on the do-not-contact list.
- **Analytics follow people, not dates.** The funnel takes everyone invited in a period and asks how far those same people got.
- **Version tests don't guess.** They need 50 sends a side and p < 0.05 before they name a winner. New wording starts with fresh results.
- **The demo data is earned.** The seed plays twelve weeks through the real engine, so no chart has a made-up total.
- **Webhooks don't lose events.** Each one keeps its own place in the event log, so a failed call is tried again on the next run, in order. Receivers may see an event twice and can tell by its `id`.
- **Security.** PBKDF2 password hashes, hashed session tokens in HttpOnly SameSite cookies, sign-in throttling, role checks on the server, JSON-only writes, a content security policy, webhook calls that can't reach the server's own network, and CSV export that defuses spreadsheet formulas.

### The static demo

`npm run build:demo` makes a single HTML file. It holds the same API, rules and SQL, running on Postgres compiled to WebAssembly ([PGlite](https://pglite.dev)) in the browser. It needs no server, has no login, and starts over on reload.

## The public demo on Vercel

1. Import this repository at [vercel.com/new](https://vercel.com/new). `vercel.json` sets the build, so leave the settings as they are.
2. In the project, open Storage and create a new Neon database in Singapore. That adds `DATABASE_URL`.
3. Redeploy.

Visitors pick a role instead of signing in, and all share one workspace. The first visit of each day (UTC) **wipes the database** and puts the demo back, so never point this build at a database you want to keep. Webhooks are never called from it.

`npm run build:vercel` makes the build and [`server/vercel.ts`](server/vercel.ts) is the function. The normal server doesn't use either.

## Limits of this version

- One workspace per database, and scheduling is in UTC.
- Reply triage is a set of rules in English, not a language model. A person can correct any label.
- `CLOCK=real` runs the worker on the wall clock, still with the simulated channel. A real provider would implement `Channel` with an inbox and an outbox table, which `open` and `close` are there for.
- Foreword sends no email. An admin sets a new person's first password and passes it on.
