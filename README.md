# Night Watch

Real-time fraud decision API for the simulated Byte City Bank, built for Mission 01 of the RUET CSE Fest 2K27 AI
Hackathon.

A grader streams the events of many simulated banking nights to `POST /decide`. For each event the service puts it in
its place in its night (events can arrive out of order, twice, or never), keeps that night's balances, holds, freezes
and history, compiles the night's fraud rules from plain English into exact rules, evaluates them, and returns one
deterministic JSON answer within the 8 second limit.

## Links

| What | URL | For |
|------|-----|-----|
| Base URL (the one submitted) | <https://night-watch-production-24c3d681.up.railway.app> | The grader. In a browser it redirects to the API reference. |
| Health check | `GET` <https://night-watch-production-24c3d681.up.railway.app/health> | The grader. Answers `200 {"status":"ok"}`. |
| Decision endpoint | `POST` <https://night-watch-production-24c3d681.up.railway.app/decide> | The grader. One event per request; every event type uses this route. |
| API reference | <https://night-watch-production-24c3d681.up.railway.app/docs> | People. Every event schema, a sample night to send from the browser, every error code. |
| OpenAPI 3.0 document | <https://night-watch-production-24c3d681.up.railway.app/docs-json> | Tools: Postman, Insomnia, code generators. |
| Source | <https://github.com/smrifat1411/night-watch> | This repository. |

## At a glance

| | |
|---|---|
| Results | Organisers' Night 0: 40 of 40 checks on the live URL. 60 of 60 randomized nights match an independent reference model. |
| Stack | Node.js 24, TypeScript, NestJS 12, Zod 4, Vitest. No database, no AI model at request time. |
| Hosting | Railway, one always-on instance in Singapore, journal on a persistent volume. |

## Contents

[Quick start](#quick-start) · [API](#api) · [How it works](#how-it-works) · [Documentation](#documentation) ·
[Testing](#testing) · [Tech stack](#tech-stack) · [Project layout](#project-layout) · [Deployment](#deployment) ·
[Known limitations](#known-limitations) · [Team](#team) · [AI tools used](#ai-tools-used) · [Credits](#credits)

## Quick start

Requires Node.js 24 and npm.

```bash
npm ci
npm run build
npm run start:prod
```

The service listens on `http://localhost:3000`. Check it with `curl localhost:3000/health`.

| Variable      | Default | Purpose |
|---------------|---------|---------|
| `PORT`        | `3000`  | HTTP port. |
| `JOURNAL_DIR` | unset   | Directory for the per-night journal (one JSONL file per night). When unset, nothing is written to disk and a restart loses every open night. Production sets it to `/data`. |

For development, `npm run start:dev` rebuilds and restarts on every change.

## API

The full contract is the problem statement (sections 5, 7 and 8). The service has two routes, plus the API reference.
The base URL `/` redirects to `/docs`.

| Method | Path      | Answer |
|--------|-----------|--------|
| GET    | `/health` | `200 {"status":"ok"}` |
| POST   | `/decide` | One event in, one JSON response out. Every event type uses this route. |
| GET    | `/docs`   | Interactive API reference (Scalar): a schema for every event type, a sample night to send in order, every error code |
| GET    | `/docs-json` | The OpenAPI 3.0 document, for Postman, Insomnia or code generators |

### Example

Night `S-207` was opened by a `SESSION_START` (seq 1) with one account, `A-501`, opening balance 120000 Taka, and one
rule, `R-SE-01`: "If it's a transfer to a payee the customer has never paid before and the amount is 40000 Taka or
more, hold it for the analysts as a social engineering scam." Seq 2 is a transfer to a new payee:

```bash
curl -s https://night-watch-production-24c3d681.up.railway.app/decide \
  -H 'Content-Type: application/json' \
  -d '{
    "session_id": "S-207", "seq": 2, "type": "TRANSFER",
    "ts": "2026-12-10T23:05:00+06:00", "received_at": "2026-12-10T23:05:02+06:00",
    "customer": { "id": "C-501", "segment": "ELDERLY", "age_band": "60+", "account_age_days": 3200,
                  "last_active_days": 4, "avg_monthly_out": 12000, "home_geo": "Khulna" },
    "account_id": "A-501", "amount": 45000, "rail": "BEFTN", "device_id": "D-7c1a", "geo": "Khulna",
    "counterparty": { "account_id": "X-930", "bank": "Pioneer Bank", "name": "Hasan Enterprise", "first_seen": null },
    "memo": "prize processing fee"
  }'
```

```json
{
  "decision": "HOLD",
  "reason_codes": ["SOCIAL_ENGINEERING_SCAM"],
  "matched_rules": ["R-SE-01"],
  "actions": [],
  "facts": { "counterparty.is_new": true },
  "balance_after": 75000,
  "explanation": "HOLD: SOCIAL_ENGINEERING_SCAM (rules R-SE-01 matched)."
}
```

A HOLD reserves the amount, so the available balance drops to 75000 until an analyst verdict releases or captures it.

### Errors

An event that cannot be accepted gets a status and the body `{"error":"<CODE>"}`. Both are graded.

| Status | `error`              | When |
|--------|----------------------|------|
| 400    | `MALFORMED_JSON`     | The body is not valid JSON, or not a JSON object. |
| 400    | `MISSING_FIELD`      | A required field is absent, or present with the value null. |
| 400    | `INVALID_FIELD`      | A field has the wrong type or an impossible value: non-integer or non-positive amount, unknown rail, a malformed timestamp, an `account_id` that belongs to another customer, and so on. |
| 400    | `UNKNOWN_TYPE`       | `type` is not one of the event types. |
| 400    | `UNKNOWN_SESSION`    | The `session_id` has had no `SESSION_START`. |
| 400    | `UNKNOWN_ACCOUNT`    | A money event's `account_id`, or the `counterparty.account_id` of an `INTERNAL` transfer, is not in `config.accounts`. |
| 409    | `PAYLOAD_MISMATCH`   | A `seq` already received arrives with a different payload. |
| 409    | `STALE_SEQ`          | An event arrives after the night has already moved past its `seq` without it. |
| 422    | `COMPILATION_FAILED` | The ruleset of a valid `SESSION_START` or `RULES_UPDATE` could not be compiled at all. A single rule text the compiler cannot read is skipped instead, and the event gets `200 ACK`. |

A 400 changes no state and does not take its seq's turn. A 422 does take its turn.

## How it works

```mermaid
---
title: "Container view: the Night Watch service and its neighbours"
---
flowchart LR
    grader(["Grader<br/>external system<br/>plays simulated nights over HTTPS"])
    reader(["Developer or judge<br/>person with a browser<br/>reads and tries the API"])
    cdn(["jsDelivr CDN<br/>external system<br/>serves the Scalar UI script"])
    volume[("Journal<br/>Railway volume at /data<br/>one JSONL file per night")]
    subgraph app["Night Watch: one Node.js 24 process, NestJS 12, on Railway"]
        health["health<br/>Nest controller<br/>liveness answer"]
        docs["API reference<br/>@nestjs/swagger and Scalar<br/>OpenAPI document and the /docs page"]
        decide["decide<br/>Nest controller and Zod schemas<br/>parse, validate, error codes"]
        night["night<br/>Nest service<br/>session store, sequencer, gap timer, journal"]
        bank["bank<br/>TypeScript class, one per night<br/>ledger, decision pipeline, verdicts"]
        rules["rules<br/>TypeScript functions<br/>compiler, evaluator, facts and features"]
    end
    grader -->|"GET /health"| health
    grader -->|"POST /decide with one JSON event"| decide
    reader -->|"GET /docs and GET /docs-json"| docs
    reader -->|"loads the reference UI script"| cdn
    decide -->|"submits the validated event"| night
    night -->|"applies the event at its turn"| bank
    bank -->|"compiles rulesets, evaluates the live ruleset"| rules
    night -->|"appends each input before the reply"| volume
    volume -.->|"replayed once at boot"| night
```

1. `decide` reads the body as text, parses it, and validates it with one Zod schema per event type.
2. The per-night sequencer processes events in `seq` order, holds early arrivals until their turn, replays the stored
   answer to duplicates, and gives up a missing seq after the night's `gap_timeout_ms`.
3. Rulesets are compiled from English by a hand-written parser driven by the Rule Language keyword table. No model is called.
4. Money events run through the bank's decision pipeline: credit, frozen check, funds check, rules, hold capacity, freeze.
5. Every state change is appended to a per-night journal before the reply, so a restart replays to the same state.

The hard part is order. Events of one night can arrive early, twice, or never; this is how one wave is handled:

```mermaid
---
title: "Runtime view: an out-of-order wave and a duplicate in one night"
---
sequenceDiagram
    participant G as Grader
    participant N as night sequencer
    participant J as Journal
    participant B as bank pipeline
    Note over N: head is 3
    G->>N: POST seq 4
    Note over N: 4 is ahead of head. Buffer it, keep the request open, timer due at arrival of 4 + 1500 ms
    G->>N: POST seq 3, about 50 ms later
    N->>J: append 3
    N->>B: process 3
    B-->>N: response for 3
    N-->>G: 200, response for seq 3
    N->>J: append 4
    N->>B: process 4 from the buffer
    B-->>N: response for 4
    N-->>G: 200, response for seq 4
    Note over N: head is 5, buffer empty, timer cleared
    G->>N: POST seq 3 again, same payload
    N-->>G: 200, the stored response for seq 3, nothing recomputed or journaled
```

More detail, including a gap give-up sequence and the money-event state diagram, is in
[docs/architecture.md](docs/architecture.md).

## Documentation

| Document | What it covers |
|----------|----------------|
| [Architecture](docs/architecture.md) | Goals, the container view, the life of a request, sequencing, the decision pipeline, the money states, the API reference, deployment, risks |
| [Decision records](docs/adr/) | One short record per design decision, citing the problem statement |
| [Testing](docs/testing.md) | Every test layer, how to run it, and the measured results |
| [API reference](https://night-watch-production-24c3d681.up.railway.app/docs) | The live, interactive contract: schemas, examples, error codes |

Decision records:

- [ADR 0001](docs/adr/0001-deterministic-rule-compiler.md): rules are compiled by a hand-written parser, with no model calls at request time
- [ADR 0002](docs/adr/0002-single-instance-in-memory-journal.md): one instance, in-memory state, append-only journal
- [ADR 0003](docs/adr/0003-gap-timeout-from-first-arrival.md): the gap timeout runs from the arrival of the first waiting event
- [ADR 0004](docs/adr/0004-duplicate-replay.md): duplicates replay the stored response; payloads compare without delivery metadata
- [ADR 0005](docs/adr/0005-combining-matched-rules.md): several matched rules: the most severe decision wins, reasons in evaluation order
- [ADR 0006](docs/adr/0006-validation-order.md): validation order: each defect reaches its own check first
- [ADR 0007](docs/adr/0007-raw-body-json-parsing.md): `/decide` reads the body as text and parses the JSON itself

## Testing

```bash
npm run lint                       # oxlint, type-aware
npx tsc --noEmit -p tsconfig.json  # type check
npm test                           # unit tests (rule compiler, evaluator, features)
npm run test:e2e                   # HTTP contract, sequencing, money pipeline, restart recovery
```

CI runs the same four commands on every push and pull request to `main`. Night replays, the fuzzer and the load test
run against a deployed service. Latest results, measured on 10 Dec 2026:

| Check | Result |
|-------|--------|
| Rule engine unit tests | 209 passing |
| End-to-end tests | 47 passing |
| Night 0, the organisers' sample night, on the live URL | 40 of 40 checks pass |
| Trap nights, hand-written | 20 of 22 pass; 2 differ on purpose |
| Randomized nights checked against an independent reference model | 60 of 60 pass |
| Validation fuzzer, 1000 bodies | Every answer a status the problem statement allows, with a JSON body |
| Load test on the live URL | 382 requests, 0 errors, p95 776 ms |

The test strategy, how to run each check and why two trap nights differ are in [docs/testing.md](docs/testing.md).

## Tech stack

| Area         | Choice |
|--------------|--------|
| Runtime      | Node.js 24 |
| Language     | TypeScript, ES modules |
| Framework    | NestJS 12 on Express |
| Validation   | Zod 4 |
| API docs     | OpenAPI 3.0 from `@nestjs/swagger`, request schemas generated from the Zod schemas, rendered by Scalar |
| Tests        | Vitest 4, Supertest |
| Lint, format | oxlint (type-aware), Prettier |
| Hosting      | Railway, one instance, persistent volume |
| Storage      | In memory, plus an append-only JSONL journal per night. No database. |

## Project layout

```text
src/
  main.ts, setup.ts     bootstrap, raw-text body parser, global JSON error filter
  docs.ts               OpenAPI document and the API reference at /docs
  health/               GET /health
  decide/               POST /decide: HTTP, JSON parsing, Zod schemas, error codes
  night/                per-night store, seq ordering, gaps, duplicates, journal
  bank/                 ledger (balances, holds, freezes, hold capacity) and the decision pipeline
  rules/                English rule compiler, evaluator, facts and time-window features, with unit tests
test/                   end-to-end tests against the HTTP app
docs/                   architecture, decision records (adr/), testing
.railway/railway.ts     Railway service definition
```

## Deployment

The service runs on Railway as a single instance in the Singapore region (`asia-southeast1`), defined in
[.railway/railway.ts](.railway/railway.ts):

- one replica, sleep disabled, restart policy `ALWAYS`;
- a persistent volume mounted at `/data`, with `JOURNAL_DIR=/data`, holds the journal;
- the health check is `GET /health`;
- start command `node dist/main.js`.

One instance keeps every night in one process (see [ADR 0002](docs/adr/0002-single-instance-in-memory-journal.md)).
Deploys are manual. CI only lints, type-checks and tests; it never deploys.

## Known limitations

- One instance by design. A night's state, its waiting requests and its gap timer live in one process, and the
  Railway volume allows one replica. Scaling out would mean partitioning by `session_id`
  ([architecture](docs/architecture.md#scaling-beyond-one-instance-not-built)); it is not built.
- State is in memory, made durable by a journal on one volume. A restart replays the journal, but requests open at
  that moment are lost, and a redeploy has a few seconds of downtime. Losing the volume loses every open night.
- The journal is written without an fsync per line. It survives a process crash, not a host crash.
- The compiler reads the wording of the Rule Language (§1.7 conventions, §2 keyword table). A rule text outside that
  wording is skipped rather than guessed: the rest of the ruleset still runs, and that rule never matches.
- A night is removed 6 hours after its `SESSION_END`. A night that never gets `SESSION_END` is never removed: it
  stays in memory and on the volume, and a restart loads it again.
- Duplicates compare without `received_at`, so two copies that differ only there count as the same event
  ([ADR 0004](docs/adr/0004-duplicate-replay.md)).
- How several matched rules combine is our reading of the pack, not a confirmed rule
  ([ADR 0005](docs/adr/0005-combining-matched-rules.md)).
- The API reference page at `/docs` loads its UI script from a CDN (jsDelivr). Without that CDN the page is blank;
  `/docs-json` and the API itself do not depend on it.

## Team

| Member            | Role |
|-------------------|------|
| Rifat Hossain     | Team lead, backend: HTTP API, validation, sequencing, journal, ledger, decision pipeline |
| Nabil             | Rule engine: English rule compiler, evaluator, facts and features |
| Gupinath Talukdar | QA and documentation: test harness, trap nights, README and docs |

## AI tools used

- **Claude Code** (Anthropic), used as a coding assistant.

The running service calls no AI model. Every answer comes from deterministic code.

## Credits

Runtime dependencies:

| Package                    | Purpose |
|----------------------------|---------|
| `@nestjs/common`           | NestJS decorators, pipes, exceptions and the logger |
| `@nestjs/core`             | NestJS application core and dependency injection |
| `@nestjs/platform-express` | Express HTTP adapter for NestJS |
| `@nestjs/swagger`          | OpenAPI document for the API reference |
| `@scalar/nestjs-api-reference` | API reference page at `/docs` |
| `reflect-metadata`         | Decorator metadata required by NestJS |
| `rxjs`                     | Reactive streams library required by NestJS |
| `zod`                      | Request schema validation |

Development dependencies:

| Package                | Purpose |
|------------------------|---------|
| `@nestjs/cli`          | Build (`nest build`) and dev server |
| `@nestjs/schematics`   | Code generators used by the Nest CLI |
| `@nestjs/testing`      | Test module for e2e tests |
| `@types/express`       | TypeScript types for Express |
| `@types/node`          | TypeScript types for Node.js |
| `@types/supertest`     | TypeScript types for Supertest |
| `@vitest/coverage-v8`  | Coverage reports for Vitest |
| `oxlint`               | Linter |
| `oxlint-tsgolint`      | Type-aware lint rules for oxlint |
| `prettier`             | Code formatter |
| `railway`              | Railway CLI and the infrastructure-as-code definition in `.railway/` |
| `source-map-support`   | Source-mapped stack traces |
| `supertest`            | HTTP assertions in e2e tests |
| `typescript`           | TypeScript compiler |
| `vite`                 | Build tool Vitest runs on |
| `vitest`               | Test runner |

Platforms and projects: [Node.js](https://nodejs.org), [NestJS](https://nestjs.com),
[Express](https://expressjs.com), [Zod](https://zod.dev), [Vitest](https://vitest.dev),
[Railway](https://railway.com) (hosting).

The running service uses no external API, model or dataset. The one model used during development is listed under
[AI tools used](#ai-tools-used). The problem statement, the Rule Language and the Night 0 practice night come from the
RUET CSE Fest 2K27 AI Hackathon organisers.
