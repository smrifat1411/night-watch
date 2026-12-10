# ADR 0006: Validation order: each defect reaches its own check first

Status: Accepted, 10 Dec 2026

## Context
"Each invalid test event has exactly one problem. An invalid event (400) changes no state, is not stored, and does not
take its seq's turn" and "Status and code are both graded." (PS §8.4). The codes overlap at the edges: a missing `type`
could be read as `UNKNOWN_TYPE`, a missing `account_id` as `UNKNOWN_ACCOUNT`, a null `session_id` as
`UNKNOWN_SESSION`. With one defect per event, the code is right exactly when no earlier check fires on that defect.

## Decision
Checks run in this order; the first failure answers.
1. Body: not valid JSON, or not a JSON object: `MALFORMED_JSON` ([ADR 0007](0007-raw-body-json-parsing.md)).
2. `type`: absent or null: `MISSING_FIELD`; not one of the PS §7.3 types: `UNKNOWN_TYPE`.
3. Envelope and the fields of that type, one Zod schema per type; the first issue decides. Absent or null:
   `MISSING_FIELD` ("A required field is absent, or present with the value null"), except `memo`, which "may be absent
   or null", and `counterparty.first_seen`, which may be null though "The key itself is required". Anything else
   wrong: `INVALID_FIELD`.
4. Session: no `SESSION_START` yet for the `session_id`: `UNKNOWN_SESSION`. A `SESSION_START` opens the session.
5. Accounts: a money event's `account_id`, or an INTERNAL transfer's `counterparty.account_id`, not in the session's
   `config.accounts`: `UNKNOWN_ACCOUNT`. An `account_id` that belongs to another customer: `INVALID_FIELD`, since it
   is "always the account of the event's customer" (PS §7.4).
6. Sequencer: replay, `PAYLOAD_MISMATCH`, `STALE_SEQ`, buffer or process ([ADR 0004](0004-duplicate-replay.md)).
7. At the event's turn, a ruleset that cannot be compiled at all: 422 `COMPILATION_FAILED`, which takes the turn.

## Consequences
- Each check only sees input the earlier ones accepted: lookups get a well-formed id, and a schema gets a known type.
- Every 400 comes before the sequencer, so an invalid copy of a known seq gets its 400 and leaves the slot as it was.
- 400 and 409 answers are sent at once and do not wait for the seq's turn.
