# Foreword

A B2B LinkedIn outbound system: outreach campaigns, lead management, a shared inbox and sales analytics in one place. Full stack, in TypeScript.

![Overview](docs/overview.png)

**Sending is simulated.** The people and companies are invented, and nothing reaches LinkedIn. Everything around that is real: the database, the scheduler, the limits, the API and the numbers. LinkedIn [restricts unapproved automation](https://www.linkedin.com/help/linkedin/answer/a1341387), so this project stops at a clean `Channel` interface instead of shipping a bot.

## Run it

Needs Node 22.18 or later. No other services.

```sh
npm install
npm run build
npm start        # http://localhost:8787
```

| Demo account | Password | Can |
|---|---|---|
| `admin@foreword.example` | `demo-admin` | Everything |
| `rep@foreword.example` | `demo-rep` | Everything except limits, scoring, change log and reset |

Press **Run 1 day** at the top to move the demo clock: invitations go out, people accept, replies arrive.

Other commands: `npm run dev` (API and client with reload), `npm test`, `npm run typecheck`, `npm run build:demo` (see below). Settings are in `.env.example`. There is a `Dockerfile` too. The demo passwords are public, so set `DEMO=false` on anything reachable from the internet.

## What it does

- **Campaigns.** Sequences of profile views, likes, one invitation and follow-up messages, with waits, variables, live previews and two-version tests.
- **Leads.** Search, filters, CSV import with preview and duplicate checks, export, bulk actions, a fit score that shows its working, and a do-not-contact list.
- **Inbox.** Replies from every sender, sorted by intent, with saved replies and meeting booking.
- **Pipeline.** Warm reply to won or lost, by drag or menu.
- **Analytics.** Funnel, weekly activity, and results by campaign, sender, industry and seniority.
- **Senders.** Daily and weekly limits, working hours, warm-up for new accounts.

![Campaign](docs/campaign.png)
![Analytics](docs/analytics.png)

## How it is built

```
server/
  engine.ts      the scheduler: what is due, within which limits, and what came back
  channel.ts     the interface to the outside, and the simulated version of it
  app.ts         REST API (Hono, validated with Zod)
  auth.ts        accounts, sessions, roles
  campaigns.ts leads.ts analytics.ts   queries and rules per area
  domain/        pure functions: scoring, reply triage, templates, CSV, statistics
  db.ts          schema; db.node.ts runs it on node:sqlite
web/             React client
```

Decisions worth a look:

- **Limits belong to people, not campaigns.** The engine works hour by hour, spreads what is left of the daily allowance over the working day, and counts the weekly allowance over a rolling seven days. After downtime a live server carries on from now instead of sending its backlog in a burst.
- **One live sequence per lead**, enforced by a partial unique index and not only by code.
- **A reply stops the sequence.** An out-of-office answer only delays it by a week. An opt-out puts the person on the do-not-contact list.
- **Analytics follow people, not dates.** The funnel takes everyone invited in a period and asks how far those same people got.
- **Version tests don't guess.** They need 50 sends a side and p < 0.05 before they name a winner. New wording starts with fresh results.
- **The demo data is earned.** The seed plays twelve weeks through the real engine, so no chart has a made-up total.
- **Security.** PBKDF2 password hashes, hashed session tokens in HttpOnly SameSite cookies, sign-in throttling, role checks on the server, JSON-only writes, a content security policy, and CSV export that defuses spreadsheet formulas.

### The static demo

`npm run build:demo` makes a single HTML file. It holds the same API, engine and SQL, running on SQLite compiled to WebAssembly in the browser. It needs no server, has no login, and starts over on reload.

## Limits of this version

- One workspace per database, and scheduling is in UTC.
- Reply triage is a set of rules in English, not a language model. A person can correct any label.
- `CLOCK=real` runs the worker on the wall clock, still with the simulated channel. A real provider would implement `Channel` through a queue, because its calls would be asynchronous.
- Accounts are created by the seed or the first run. There is no screen for managing them yet.
