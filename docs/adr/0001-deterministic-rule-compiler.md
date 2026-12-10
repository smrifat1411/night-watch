# ADR 0001: Rules are compiled by a hand-written parser, with no model calls at request time

Status: Accepted, 10 Dec 2026

## Context
Rules arrive as English inside `SESSION_START` and `RULES_UPDATE`. PS §2 leaves the method open (a hand-written
parser or a model) but fixes the meaning: "The wording is free, but every text has exactly one meaning: the desk
follows published conventions (Rule Language §1.7) and only uses what the keyword table defines (Rule Language §2)."
It also says "Given the same night, a correct service always produces the same responses." Every `/decide` call must
be answered within 8 s (PS §12), and a ruleset we fail to read costs its event: `COMPILATION_FAILED` is "Never the
expected answer" (PS §8.4).

Calling a language model per ruleset would put a network service and its latency on the request path, allow answers
that drift between calls or model versions, and add a dependency that has to stay up for the 48-hour window.

## Decision
The `rules` module compiles each ruleset with a parser written against the §1.7 conventions and the keyword table:
English text in; an exact condition, decision, reason and stop flag out. A ruleset is compiled once and replaces the
live one at its event's turn. The evaluator reads only the event and facts and features computed from the night's own
history. Nothing on the request path makes a network call.

## Consequences
- The same text always compiles to the same rule, and the compiler is tested offline like any other function.
- Compiling and evaluating take microseconds, far inside the 8 s limit.
- A phrase the keyword table does not define becomes a condition on a missing fact, which does not match (RL §1.1).
  A rule text the parser cannot read at all is skipped and logged: the rest of the ruleset loads and the event gets
  `200 ACK`, because `COMPILATION_FAILED` is never the expected answer. Only a ruleset that cannot be compiled at all
  is answered 422, and the night then goes on as RL §1.8 describes.
- Supporting a new phrasing means a code change and a test.
- No API keys and no third-party uptime to manage.
