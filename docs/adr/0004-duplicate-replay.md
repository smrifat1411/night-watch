# ADR 0004: Duplicates replay the stored response; payloads compare without delivery metadata

Status: Accepted, 10 Dec 2026. The meaning of "same payload" is our reading; the pack does not define it.

## Context
"The same event may reach you more than once (same seq, same payload). Answer a duplicate with exactly the response
you gave that seq the first time, even if the rules have changed since." (PS §6). `PAYLOAD_MISMATCH` is for "A seq
you already have arrives with a different payload", and `STALE_SEQ` for "An event arrives after the night has already
moved past its seq without it" (PS §8.4). PS §7.2 says `received_at` is "delayed by the network by different amounts"
and "No rule and no pipeline step uses it", and "Fields that are not listed in this document may appear on any event.
Ignore them."

## Decision
- The response of every processed seq is stored as status plus body, a 422 included, and a duplicate gets it back
  verbatim. Nothing is recomputed, so later rules or balances cannot change it.
- A buffered seq is also "a seq you already have". An identical copy waits with the original and gets the same answer
  when it is processed.
- Payloads compare as the validated event, which keeps only the fields the pack lists, with `received_at` removed.
  Key order and whitespace do not matter.
- A different payload gets 409 `PAYLOAD_MISMATCH` and the first copy keeps the slot. Any copy of a given-up seq gets
  409 `STALE_SEQ`. Both are answered at once, change nothing and are not journaled.

## Consequences
- A grader that re-stamps `received_at` or adds unlisted fields on a copy still gets the replay, not a 409.
- A copy that differs only in `received_at` counts as the same event. We accept this: no answer depends on it.
- Memory grows with the stored responses of a night; removal 6 hours after `SESSION_END` bounds it.
