# ADR 0005: Several matched rules: the most severe decision wins, and only its rules give reasons

Status: Accepted, 10 Dec 2026. Confirmed by the organisers on Discord (10 Dec, 20:31 BST): "The rule engine chooses
the strictest decision among the matched rules" and "reason_codes contains reasons only from matched rules whose
decision is the winning rule-engine decision".

## Context
Rules run in order: "Lower is evaluated first. Ties are broken by id in ascending code-point order." A stop rule ends
the run: "If this rule matches, no later rule is evaluated." (RL §1.2). Several rules without stop can match one event,
and no sentence in the pack says how their decisions combine. The nearest are PS §10.2 step 6, "The final decision is
DECLINE and any matched DECLINE rule has "freeze": true", which treats the decision as one value over the matched set
and lets any matched DECLINE rule freeze; and PS §8.2, where `reason_codes` come "From the matched rules, or one system
code from the pipeline. Order matters. ["NONE"] when there is nothing to report."

## Decision
- Final decision: the most severe among the matched rules, DECLINE over HOLD over APPROVE. If no rule matched, the
  ruleset's default applies.
- `reason_codes`: the reasons of the matched rules whose decision is the final one, in evaluation order, with NONE
  and repeats dropped (the first is kept); an empty list becomes `["NONE"]`.
- `matched_rules`: ids in evaluation order, up to and including a matching stop rule.
- Each of the two combinations is one small function, so a different answer from the organisers is a one-line change.

## Consequences
- A HOLD or DECLINE from any matched rule is never dropped. For a bank this is the conservative choice.
- A stop rule is the only way an earlier rule keeps a later, more severe rule from overriding it. An earlier APPROVE
  rule without stop cannot lower a later HOLD or DECLINE; it only beats the default.
- Counter-evidence we accept: under this reading the clause "The final decision is DECLINE" in step 6 is always true
  once a DECLINE rule matched, so it adds nothing.
- The readings differ only when a less severe rule without stop comes before a more severe one, or the reverse.
