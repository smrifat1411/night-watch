# Night Watch

[![CI](https://github.com/smrifat1411/night-watch/actions/workflows/ci.yml/badge.svg)](https://github.com/smrifat1411/night-watch/actions/workflows/ci.yml)

Night Watch is a real-time fraud decision service for the simulated Byte City Bank, built for Mission 01 of the
RUET CSE Fest 2K27 AI Hackathon. A grader streams the events of many simulated banking nights to `POST /decide`. For
each event the service puts it in its place in its night (events can arrive out of order, twice, or never), keeps that
night's balances, holds, freezes and history, compiles the night's fraud rules from plain English into exact rules,
evaluates them, and returns one deterministic JSON answer within the 8 second limit.

Live service: <https://night-watch-production-24c3d681.up.railway.app>
API reference (try requests in the browser): <https://night-watch-production-24c3d681.up.railway.app/docs>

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
| 400    | `INVALID_FIELD`      | A field has the wrong type or an impossible value: non-integer or non-positive amount, unknown rail, a malformed timestamp, and so on. |
| 400    | `UNKNOWN_TYPE`       | `type` is not one of the event types. |
| 400    | `UNKNOWN_SESSION`    | The `session_id` has had no `SESSION_START`. |
| 400    | `UNKNOWN_ACCOUNT`    | A money event's `account_id`, or the `counterparty.account_id` of an `INTERNAL` transfer, is not in `config.accounts`. |
| 409    | `PAYLOAD_MISMATCH`   | A `seq` already received arrives with a different payload. |
| 409    | `STALE_SEQ`          | An event arrives after the night has already moved past its `seq` without it. |
| 422    | `COMPILATION_FAILED` | The English of a valid `SESSION_START` or `RULES_UPDATE` could not be turned into rules. |

A 400 changes no state and does not take its seq's turn. A 422 does take its turn.

## How it works

1. `decide` reads the body as text, parses it, and validates it with one Zod schema per event type.
2. The per-night sequencer processes events in `seq` order, holds early arrivals until their turn, replays the stored
   answer to duplicates, and gives up a missing seq after the night's `gap_timeout_ms`.
3. Rulesets are compiled from English by a hand-written parser driven by the Rule Language keyword table. No model is called.
4. Money events run through the bank's decision pipeline: credit, frozen check, funds check, rules, hold capacity, freeze.
5. Every state change is appended to a per-night journal before the reply, so a restart replays to the same state.

See [docs/architecture.md](docs/architecture.md) and the decision records:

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

CI runs the same four commands on every push and pull request to `main`. The test strategy and the measured results
are in [docs/testing.md](docs/testing.md).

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
