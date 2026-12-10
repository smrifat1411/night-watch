# Architecture

Night Watch is a real-time fraud decision service for the simulated Byte City Bank. The grader plays simulated
banking nights against it. Each night has its own `session_id`, and every event of the night arrives as a
`POST /decide`. For each event the service puts it in its place in the night, keeps the night's bank state, evaluates
the live ruleset (written in English), and returns exactly one response within 8 seconds. `GET /health` returns
`{"status":"ok"}`.

The contract is the problem statement (PS) and its companion, the Rule Language (RL); section numbers below refer to
them. Where the pack is silent or open to more than one reading, the choice is recorded as an ADR (list at the end).

Stack: NestJS 12 on Node, TypeScript, ESM, Zod for validation. Deployed on Railway as one instance.

Four properties shape the design:

- Deterministic: the same night always gets the same answers (PS §2). No network calls are made while deciding,
  and the only wall-clock input, the gap timer, is written to the journal.
- One owner per night: a night's state, its waiting requests and its gap timer live in one process.
- Synchronous processing: an event is processed start to finish without yielding, so nothing interleaves with it.
- Journal before reply: every state change is on disk before its answer leaves the process.

## Modules

One NestJS feature module per concern:

| Module   | Responsibility |
|----------|----------------|
| `decide` | HTTP only. `POST /decide` with `@HttpCode(200)`. Reads the body as text and parses it itself, validates it with one Zod schema per event type, and maps each defect to its error code. A global exception filter makes every answer JSON. |
| `night`  | Per-session store, the sequencer (order, buffering, duplicates, gap give-ups) and the journal. |
| `bank`   | The ledger (balances, holds, freezes, hold capacity) and the PS §10.2 decision pipeline. Analyst verdicts release or capture holds and mark confirmed-fraud payees. |
| `rules`  | Compiles the English rules into exact rules, using the RL keyword table and §1.7 conventions. Evaluates them against facts and time-window features computed from the night's history. |

```mermaid
flowchart LR
    grader(["Grader"])
    volume[("Railway volume at /data<br/>one JSONL file per night")]
    subgraph app["One Node process"]
        health["health route"]
        decide["decide<br/>parse, validate, error codes"]
        night["night<br/>session store, sequencer, journal"]
        bank["bank<br/>ledger, decision pipeline, verdicts"]
        rules["rules<br/>compiler, evaluator, facts and features"]
    end
    grader -->|"GET /health"| health
    grader -->|"POST /decide"| decide
    decide -->|"valid event"| night
    night -->|"rulesets, at their turn"| rules
    night -->|"money events and verdicts, at their turn"| bank
    bank -->|"evaluate the live ruleset"| rules
    night -->|"append before reply"| volume
    volume -.->|"replay at boot"| night
```

### Life of a request

1. `decide` parses the raw body; anything that is not a JSON object is `MALFORMED_JSON` ([ADR 0007](adr/0007-raw-body-json-parsing.md)).
2. `decide` checks `type`, then that type's schema, then the session and the accounts. The first failure answers 400
   ([ADR 0006](adr/0006-validation-order.md)). A 400 changes no state.
3. The sequencer either answers at once (a duplicate's stored response, a 409), processes the event now, or buffers it
   until its turn.
4. At its turn the event is applied: a ruleset is compiled, a money event goes through the pipeline, a verdict settles
   a hold, any other event is recorded in the history. The response is stored under the seq, the event is appended to
   the journal, and the reply is sent.

## Sequencing

Within a night, `seq` runs 1..N and is the event's place in the night, but "The events of a night may not reach you
in the order they happened" (PS §6). Each night keeps `head`, the next seq to process.

| Arriving `seq` | Answer | State change |
|----------------|--------|--------------|
| equals `head` | processed now; then buffered successors are drained in seq order | yes |
| above `head`, not seen before | buffered: the HTTP request stays open (a pending promise) until its turn | buffer only |
| already processed, same payload | the stored status and body, verbatim, even if the rules have changed since | none |
| buffered, same payload | waits with the original and gets the same answer when it is processed | none |
| processed or buffered, different payload | 409 `PAYLOAD_MISMATCH`, at once; the first copy keeps the slot | none |
| given up | 409 `STALE_SEQ`, at once | none |

"Same payload" compares the validated event without `received_at` and without fields the pack does not list
([ADR 0004](adr/0004-duplicate-replay.md)). A 400 does not take its seq's turn. A 422 `COMPILATION_FAILED` does: it is
stored and replayed to duplicates like any other response.

The gap timer: while any event is buffered, one timer per night is due at the earliest arrival among the buffered
events plus `config.gap_timeout_ms` (1500 ms in every night, PS §6.2). When it fires, every missing seq below the lowest
buffered seq is given up together, the give-up is journaled, the buffer drains, and the timer is re-armed if a gap
remains ([ADR 0003](adr/0003-gap-timeout-from-first-arrival.md)). A held request therefore waits about 1.6 s at most,
well inside the limit: "Each /decide call is answered within 8 s, including events you hold back" (PS §12).

An out-of-order wave: seq 4 arrives before seq 3.

```mermaid
sequenceDiagram
    participant G as Grader
    participant N as night sequencer
    participant B as bank pipeline
    participant J as Journal
    Note over N: head is 3
    G->>N: POST seq 4
    Note over N: 4 is ahead of head. Buffer it, keep the request open, timer due at arrival of 4 + 1500 ms
    G->>N: POST seq 3, about 50 ms later
    N->>B: process 3
    B-->>N: response for 3
    N->>J: append 3
    N-->>G: 200, response for seq 3
    N->>B: process 4 from the buffer
    B-->>N: response for 4
    N->>J: append 4
    N-->>G: 200, response for seq 4
    Note over N: head is 5, buffer empty, timer cleared
```

A gap give-up: seqs 3 and 4 never arrive, and a late copy of 3 comes after the slot was given up.

```mermaid
sequenceDiagram
    participant G as Grader
    participant N as night sequencer
    participant J as Journal
    Note over N: head is 3. Seqs 3 and 4 were dropped on the way
    G->>N: POST seq 5 at t = 0 ms
    Note over N: buffer 5, timer due at t = 1500 ms
    G->>N: POST seq 6 at t = 60 ms
    Note over N: buffer 6, the deadline does not move
    Note over N: t = 1500 ms, the timer fires
    N->>J: append give-up of 3 and 4
    N->>N: process 5
    N->>J: append 5
    N-->>G: 200, response for seq 5
    N->>N: process 6
    N->>J: append 6
    N-->>G: 200, response for seq 6
    Note over N: head is 7, buffer empty
    G->>N: POST late copy of seq 3, at least 4 s after the give-up
    N-->>G: 409 STALE_SEQ, nothing changes
```

## Decision pipeline (PS §10.2)

Every valid, new money event goes through these steps in order. The first step that produces a response ends the
pipeline, except that steps 5 to 7 always follow step 4. Non-money events skip the pipeline: they are recorded in the
history and answered `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`.

```mermaid
flowchart TD
    start(["Valid new money event, at its turn"]) --> moneyIn{"Step 1: money coming in?"}
    moneyIn -->|yes| credit["Credit the amount<br/>APPROVE, NONE, rules not evaluated"]
    moneyIn -->|no| frozen{"Step 2: account frozen?"}
    frozen -->|yes| declineFrozen["DECLINE, ACCOUNT_FROZEN"]
    frozen -->|no| funds{"Step 3: available balance lower than amount?"}
    funds -->|yes| declineFunds["DECLINE, INSUFFICIENT_FUNDS"]
    funds -->|no| engine["Step 4: rule engine<br/>evaluate the live ruleset, combine the matched rules"]
    engine --> capacity{"Step 5: HOLD, and this Dhaka hour's capacity used up?"}
    capacity -->|yes| overCap["APPROVE, HOLD_CAPACITY_EXCEEDED<br/>matched_rules unchanged"]
    capacity -->|no| freeze{"Step 6: DECLINE, and a matched DECLINE rule has freeze?"}
    overCap --> freeze
    freeze -->|yes| doFreeze["One FREEZE action<br/>account frozen for the rest of the night"]
    freeze -->|no| noFreeze["No actions"]
    doFreeze --> apply["Step 7: apply the money effect, set balance_after"]
    noFreeze --> apply
    credit --> store["Store the response under its seq, journal it, reply"]
    declineFrozen --> store
    declineFunds --> store
    apply --> store
```

- Money effects (PS §10.1): APPROVE on a money-out event debits the amount, HOLD reserves it, DECLINE changes
  nothing. Money coming in is always credited, even into a frozen account. An approved INTERNAL transfer credits the
  receiving account at once; a held one credits it only on a LEGIT verdict.
- Combining rules: when several rules match, the most severe decision wins and `reason_codes` lists the matched
  rules' reasons in evaluation order. The pack does not state this; the reading is provisional and the question is
  with the organisers ([ADR 0005](adr/0005-combining-matched-rules.md)).
- Hold capacity (PS §10.3): counted per hour of the Dhaka clock in which the held event happened (its `ts`). Only
  final HOLDs use capacity, and capacity never comes back within the hour.
- Analyst verdicts (PS §10.4): on an open HOLD, FRAUD releases the reserved amount and LEGIT captures it (and
  credits the receiver of an INTERNAL transfer). In every other case a verdict has no money effect. FRAUD on a
  TRANSFER marks its payee as confirmed fraud for the rest of the night, whatever was decided about the transfer.
- Response: responses that reached the rule engine carry `facts`: every feature and built-in fact read by an
  enabled rule of the live ruleset. Money events also carry `balance_after` and an `explanation` (PS §8.2).

## State each night holds

| State | Contents | Changed by |
|-------|----------|------------|
| Config | accounts with opening balances, `hold_capacity_per_hour`, `gap_timeout_ms`, night window | `SESSION_START` |
| Live ruleset | the compiled rules of the latest `SESSION_START` or `RULES_UPDATE` | rule events |
| Sequencer | `head`, buffered events with their open requests, given-up seqs, the gap timer | every arrival |
| Responses | status and body of every processed seq, and the payload duplicates are compared against | every processed event |
| Balances | available balance of each A- account | money events, verdicts |
| Open holds | by seq: account, amount, and the receiving account of an INTERNAL transfer | HOLD decisions, verdicts |
| Frozen accounts | accounts frozen at step 6; a freeze is never undone | step 6 |
| Hold capacity | final HOLDs counted per Dhaka clock hour | step 5 |
| Confirmed-fraud payees | payees named by a FRAUD verdict on a TRANSFER | verdicts |
| History | every processed event in seq order, read by facts and time-window features | every processed event |

Nothing is shared between nights: "Nothing carries over from one night to another" (PS §2).

## Concurrency

"Several of your nights run at the same time" (PS §6), with bursts of up to about 30 requests (PS §12).

- Node runs the application code on one thread. Processing an event, from the sequencer's decision to the journal
  append, contains no `await`: the balance check and the debit run back to back, and the journal is written with a
  synchronous append. No other event, of this night or another, can run in between, so no lock is needed.
- There is no global lock. Nights wait on each other only for the microseconds an event takes. A buffered request is
  a pending promise, not a blocked thread.
- The gap timer runs on the same event loop, so a give-up cannot interleave with an event either.
- In a rush, seq order decides the outcome, not arrival order. Arrival only decides which events wait in the buffer.

## Durability and restarts

"Server down or unreachable: Every check until it recovers fails. There are no reruns." (PS §5.1). The service must
also stay up for the whole 48-hour evaluation window (PS §12). State is kept in memory and made durable with an
append-only journal ([ADR 0002](adr/0002-single-instance-in-memory-journal.md)):

- Each night has a file `/data/<session_id>.jsonl` on a Railway volume. One JSON line is appended per state-changing
  input: an event at its turn (including a ruleset answered 422, which takes its turn) or a gap give-up. 400 and 409
  answers and duplicates change nothing and are not written.
- The append happens before the answer is sent. Records follow the order in which the night applied them.
- At boot each file is replayed through the same code. The give-ups are in the file, so replay needs no timers and
  rebuilds the same balances, holds, freezes, history and stored responses.
- A night is removed from memory and disk 6 hours after its `SESSION_END`, which keeps the volume small.
- Requests open at the moment of a restart are lost with the process. The night resumes from its journal, and if the
  grader never resends those seqs, the gap timer gives them up.

## Error model

Every answer is JSON. An error is `{"error":"<CODE>"}` with the status below (PS §8.4). 400 and 409 answers are sent
at once, without waiting for the seq's turn, and change no state.

| Status | Code | When |
|--------|------|------|
| 200 | none | A valid event. The decision body of PS §8.1; for a duplicate, the stored body. |
| 400 | `MALFORMED_JSON` | The body is not valid JSON, or not a JSON object, whatever the Content-Type. |
| 400 | `MISSING_FIELD` | A required field is absent or null. `memo` may be absent or null; `counterparty.first_seen` may be null but its key is required. |
| 400 | `INVALID_FIELD` | Wrong type or impossible value: non-integer or non-positive amount, unknown enum value, malformed timestamp. |
| 400 | `UNKNOWN_TYPE` | `type` is not one of the PS §7.3 event types. |
| 400 | `UNKNOWN_SESSION` | The `session_id` has had no `SESSION_START`. |
| 400 | `UNKNOWN_ACCOUNT` | A money event's `account_id`, or an INTERNAL transfer's `counterparty.account_id`, is not in the session's `config.accounts`. |
| 409 | `PAYLOAD_MISMATCH` | A processed or buffered seq arrives with a different payload. |
| 409 | `STALE_SEQ` | A seq arrives after the night gave it up. |
| 422 | `COMPILATION_FAILED` | The English ruleset of a valid `SESSION_START` or `RULES_UPDATE` cannot be compiled. Takes the seq's turn; replayed to duplicates. |

The global exception filter catches anything else, so the grader never sees an HTML error page.

## Deployment

- Railway, Singapore region, one replica, app sleeping disabled, healthcheck on `/health`, started with
  `node dist/main.js`. Service settings are config as code in `.railway/railway.ts`.
- A volume is mounted at `/data`. Railway's volume reference states "Replicas cannot be used with volumes", and that a
  redeploy of a service with a volume has "a small amount of downtime". Both fit the design: one process must own each
  night, and nothing is redeployed during the evaluation window.

## Scaling beyond one instance (not built)

The stated load fits one small instance: an event costs microseconds of CPU, and waiting is timers and promises, not
threads. If it did not fit, the unit of scale is the night:

- Partition by `session_id`, the way a Kafka topic is partitioned by key. A router hashes `session_id` and always
  sends a night to the same instance. Order matters only within a night, so instances never coordinate.
- A night never splits across processes: its waiting requests and gap timer must sit next to its state, and each
  instance keeps the journals of its own nights.
- The router must read `session_id` from the JSON body, since every night uses the same URL. Moving a partition means
  moving its journals with it; the simpler path is to assign only new nights to a new instance.
- On Railway each partition would be its own service with its own volume, since a volume allows one replica.

## Decision records

| ADR | Decision |
|-----|----------|
| [0001](adr/0001-deterministic-rule-compiler.md) | Rules are compiled by a hand-written parser; no model calls at request time |
| [0002](adr/0002-single-instance-in-memory-journal.md) | One instance, in-memory state, append-only journal instead of a database |
| [0003](adr/0003-gap-timeout-from-first-arrival.md) | The gap timeout runs from the arrival of the first waiting event |
| [0004](adr/0004-duplicate-replay.md) | Duplicates replay the stored response; payloads compare without delivery metadata |
| [0005](adr/0005-combining-matched-rules.md) | Several matched rules: most severe decision, reasons in evaluation order |
| [0006](adr/0006-validation-order.md) | Validation order: each defect reaches its own check first |
| [0007](adr/0007-raw-body-json-parsing.md) | `/decide` reads the body as text and parses the JSON itself |
