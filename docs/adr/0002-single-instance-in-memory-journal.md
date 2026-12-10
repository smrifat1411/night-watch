# ADR 0002: One instance, in-memory state, append-only journal

Status: Accepted, 10 Dec 2026

## Context
"Your service keeps state for each session_id. One session is one simulated night" and "Nothing carries over from one
night to another" (PS §2). "Several of your nights run at the same time" (PS §6). Out-of-order events wait for their
turn inside open HTTP requests, and a timer decides when to stop waiting, so a night's state, its waiting requests and
its timer must be in one process. State must also survive a restart: "Server down or unreachable: Every check until
it recovers fails. There are no reruns." (PS §5.1), over a 48-hour evaluation window (PS §12).

## Decision
All nights live in memory in one Node process, keyed by `session_id`. Every state-changing input (an event at its
turn, a gap give-up) is appended synchronously to `/data/<session_id>.jsonl` before its answer is sent. At boot each
file is replayed through the same code. A night is removed from memory and disk 6 hours after its `SESSION_END`.
Railway runs one replica with a volume at `/data`.

We chose this over a database because durability is the same without the extra parts. A commit before the reply and
an append before the reply make the same promise: no answer leaves without its state on disk. A database would add a
second service to keep up for 48 hours, a network hop on every event, and transactions to keep the balance check and
the debit together, which the single thread already does here. It would not remove the need for one owner process,
because the timers and waiting requests stay in memory either way.

## Consequences
- Nights never wait on each other and no lock is needed.
- State survives a process crash or a redeploy. Surviving a host crash would need an fsync per append, which a
  database also pays at commit.
- No horizontal scaling: Railway's volume reference says "Replicas cannot be used with volumes", and a redeploy has a
  few seconds of downtime. Requests open at that moment are lost, so we do not redeploy during evaluation.
- A duplicate that arrives more than 6 hours after its night ended gets `UNKNOWN_SESSION`.
