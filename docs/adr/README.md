# Decision records

Each record explains one design decision: the context (quoting the problem statement where it speaks), the decision,
and its consequences. Format: Michael Nygard's architecture decision records.

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-deterministic-rule-compiler.md) | Rules are compiled by a hand-written parser, with no model calls at request time | Accepted |
| [0002](0002-single-instance-in-memory-journal.md) | One instance, in-memory state, append-only journal | Accepted |
| [0003](0003-gap-timeout-from-first-arrival.md) | The gap timeout runs from the arrival of the first waiting event | Accepted |
| [0004](0004-duplicate-replay.md) | Duplicates replay the stored response; payloads compare without delivery metadata | Accepted |
| [0005](0005-combining-matched-rules.md) | Several matched rules: the most severe decision wins, and only its rules give reasons | Accepted |
| [0006](0006-validation-order.md) | Validation order: each defect reaches its own check first | Accepted |
| [0007](0007-raw-body-json-parsing.md) | `/decide` reads the body as text and parses the JSON itself | Accepted |
