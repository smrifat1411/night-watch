# Testing

The grader compares every field of every response (status, decision, reason codes, matched rules, actions, balance,
each fact) with one correct answer, and we had no grader to try against during the contest. So the tests aim at the points of the
problem statement that are easy to misread.

## Layers

| Layer | Where | What it checks |
|-------|-------|----------------|
| Unit tests | `src/rules/*.spec.ts`, beside the code | The English rule compiler (each rule text against its exact compiled rule), the evaluator (`all`/`any` groups, operators, missing values, `stop`), and the time-window features and built-in facts. |
| End-to-end tests | `test/*.e2e-spec.ts` | The HTTP contract through the real Nest app: `/health`, the 400 codes (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`) and which one wins, out-of-order delivery, gap give-ups and `STALE_SEQ`, duplicates and `PAYLOAD_MISMATCH`, the money pipeline (credits, available balance, `INTERNAL` transfers, a 30-request rush decided by `seq`), restart recovery through the journal (a far-ahead `seq` included), and the API reference: `/docs` serves the page, `/` redirects to it, and every documented `200` reply equals the reply the service gives to the documented sample night. |
| Night replays | Against the live URL | Black-box: each night file is sent delivery by delivery in the grader's order and waves, and every answer is diffed field by field with the expected status and body. Night 0 and the trap nights cover holds, hold capacity, analyst verdicts and freezes end to end. |
| Trap nights | Night replays | Hand-written nights, each pinning one rule of the problem statement that is easy to misread, with the expected answers worked out by hand from the text. |
| Randomized reference nights | Night replays | Random nights whose expected answers come from an independent reference model, written from the problem statement alone without reading this code. Any difference is a misreading on one side, settled by quoting the text. |
| Rule wording corpora | Unit tests | Rule texts written in new wording, in the style the risk desk uses (Rule Language §1.7), each with its exact compiled rule, so the compiler is tested on sentences it was not written against. |
| Validation fuzzer | Against a running service | Random and mutated request bodies. Every answer must be a status the problem statement allows, with a JSON body. |
| Load test | Against the live URL | Many nights at once plus a rush of requests in one night, to measure latency and check that concurrent requests still follow `seq` order. |

## Running the tests

```bash
npm run lint                       # oxlint, type-aware
npx tsc --noEmit -p tsconfig.json  # type check
npm test                           # unit tests
npm run test:e2e                   # end-to-end tests
```

CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs these four commands on every push and pull request
to `main`. The night replays, fuzzer and load test run outside the repository against a deployed service.

## Results

Measured on 10 Dec 2026.

| Check | Result |
|-------|--------|
| Rule engine unit tests | 326 passing, including 273 rule texts in new wording |
| End-to-end tests | 47 passing |
| Night 0, the organisers' sample night, on the live URL | 40 of 40 checks pass |
| Trap nights (22, hand-written) | 20 pass fully; 2 differ on purpose (below) |
| Validation fuzzer, 1000 random bodies | Every answer a status from the problem statement, with a JSON error body |
| Load test: concurrent nights plus a rush of requests in one night, on the live URL | 382 requests, 0 errors, p95 776 ms |
| Randomized reference nights (60 seeds, about 115 deliveries each) | 60 of 60 pass every check |

### The two trap nights that differ on purpose

Both have a ruleset with one rule the compiler cannot read. The nights expected `422 COMPILATION_FAILED`; the service
answers `200 ACK`, skips the unreadable rule and keeps the rest. The problem statement says `COMPILATION_FAILED` is
"Never the expected answer" (§8.4), so every ruleset the grader sends is readable. A 422 would fail the whole event,
whereas a skipped rule costs only what it would have matched.

### What the fuzzer found

The first fuzzer run found one answer outside the contract: large bodies were refused with `413` by the body parser's
default size limit. The limit was raised to 10 MB ([src/setup.ts](../src/setup.ts)), and the rerun had no status
outside the contract.

Each rule wording corpus is written before the compiler sees it. The third (65 texts) compiled 51 exactly on first
contact. The misses were general phrasings: a passive outcome ("it is declined"), a range on one subject ("more than 0
but no more than 30 minutes ago"), and new ways to open a condition ("In the event that", "The rule matches when").
They were fixed in the compiler, and 64 of 64 now pass. One case was dropped: it splits "an analyst verdict saying the
earlier event was fraud" into a type check plus a verdict check, while the pack's own Night 0 reads a similar phrase
as one fact, so it has two readings.

The fourth corpus (69 texts) was written to break the parser: verbless conditions, outcomes split around the
condition, one subject with several bounds, groups introduced in later sentences. It compiled 28 on first contact and
52 after the fixes it prompted. The other 17 are not read yet and stay out of the tests.

## Adding a test

- A compiler or evaluator case goes in the matching `src/rules/*.spec.ts`, as a rule text and its exact compiled rule.
- An HTTP or sequencing case goes in `test/decide.e2e-spec.ts`; restart behavior goes in `test/journal.e2e-spec.ts`.
- Quote the sentence of the problem statement or Rule Language the test pins, next to the test.
