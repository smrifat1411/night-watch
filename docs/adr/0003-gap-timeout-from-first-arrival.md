# ADR 0003: The gap timeout runs from the arrival of the first waiting event

Status: Accepted, 10 Dec 2026. A reading of an open point; not confirmed by the organisers.

## Context
The pack fixes the length of the wait but not when it starts: `gap_timeout_ms` is "How long to wait for a missing
event, in milliseconds" (PS §7.7), 1500 ms in every night (PS §6.2). Three sentences bound the choice: "Each /decide
call is answered within 8 s, including events you hold back" (PS §12); "A late copy of a dropped event arrives at
least 4 s after its slot was given up" and "Stagger inside an out-of-order wave at most 100 ms" (PS §6.2).

- A: the wait for a missing seq starts when the first event behind it arrives; consecutive missing seqs share it.
- B: one wait per missing seq, restarted each time the head moves, so m missing seqs cost m x 1.5 s. Six in a row
  would hold the waiting request past 8 s. From four on, a late copy sent 4 s after a 1.5 s give-up would arrive
  before B gives that slot up.
- C: the wait starts when the previous seq was processed. Any pause in sending would give up the head of an
  out-of-order wave that is still on its way.

## Decision
Reading A. While events are buffered, one timer per night is due at the earliest arrival among them plus
`gap_timeout_ms`. When it fires, every missing seq below the lowest buffered seq is given up together and journaled,
the buffer drains in seq order, and the timer is re-armed from the earliest arrival still waiting if a gap remains (it
may then fire at once). If the missing seq arrives first, it is processed and the buffer drains the same way.

## Consequences
- A held request waits at most about the timeout plus the stagger, 1.6 s, well inside 8 s.
- A give-up is final; a late copy of that seq gets 409 `STALE_SEQ`.
- Give-ups depend on the wall clock, so they are journaled and replay never re-runs a timer.
- A 400 is not an arrival: an invalid event "does not take its seq's turn" (PS §8.4).
