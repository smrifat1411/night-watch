// Rule evaluation (RL §1.3-1.5) and the two combiners decided for several matches (Q-1, Q-2).
import { pathGet } from './facts.js';
import type {
  CompiledRule,
  CompiledRuleset,
  Condition,
  Decision,
  EvalResult,
  Facts,
  Reason,
} from './types.js';

export function evaluate(
  ruleset: CompiledRuleset,
  event: object,
  facts: Facts,
): EvalResult {
  const read = (fact: string) =>
    fact.startsWith('event.') ? pathGet(event, fact.slice(6)) : facts[fact];
  const matched: CompiledRule[] = [];
  for (const rule of ruleset.rules) {
    if (!test(rule.when, read)) continue;
    matched.push(rule);
    if (rule.stop) break;
  }
  const decision = combineDecision(matched, ruleset.default.decision);
  return {
    decision,
    reasons: combineReasons(
      matched.filter((r) => r.then.decision === decision),
      ruleset.default.reason,
    ),
    matched: matched.map((r) => r.id),
    freeze:
      decision === 'DECLINE' &&
      matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze),
  };
}

const SEVERITY: Record<Decision, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

/** Q-1 (decided): the most severe decision among the matched rules; the default when none matched. */
export function combineDecision(
  matched: readonly CompiledRule[],
  fallback: Decision,
): Decision {
  return (
    matched.reduce<Decision | undefined>(
      (d, r) =>
        d && SEVERITY[d] >= SEVERITY[r.then.decision] ? d : r.then.decision,
      undefined,
    ) ?? fallback
  );
}

/** Reasons of the matched rules that carry the winning decision (organisers, Discord 10 Dec), in evaluation order,
 * NONE and repeats dropped, ["NONE"] if nothing is left. */
export function combineReasons(
  matched: readonly CompiledRule[],
  fallback: Reason,
): Reason[] {
  if (!matched.length) return [fallback];
  const reasons = [...new Set(matched.map((r) => r.then.reason))].filter(
    (r) => r !== 'NONE',
  );
  return reasons.length ? reasons : ['NONE'];
}

const scalar = (v: unknown): v is string | number | boolean =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const fold = (s: string) => s.normalize('NFC').toLowerCase().normalize('NFC');

/** Missing, null or a type the operator does not accept makes a leaf false, neq and not_in included (RL §1.4). */
function test(c: Condition, read: (fact: string) => unknown): boolean {
  if ('all' in c) return c.all.every((x) => test(x, read));
  if ('any' in c) return c.any.some((x) => test(x, read));
  if ('not' in c) return !test(c.not, read);
  const v = read(c.fact);
  if (c.op === 'is_missing') return v === undefined || v === null;
  if (!scalar(v)) return false;
  const want = c.value;
  switch (c.op) {
    case 'eq':
      return v === want;
    case 'neq':
      return typeof v === typeof want && v !== want;
    case 'gt':
      return typeof v === 'number' && typeof want === 'number' && v > want;
    case 'gte':
      return typeof v === 'number' && typeof want === 'number' && v >= want;
    case 'lt':
      return typeof v === 'number' && typeof want === 'number' && v < want;
    case 'lte':
      return typeof v === 'number' && typeof want === 'number' && v <= want;
    case 'in':
      return Array.isArray(want) && want.includes(v);
    case 'not_in':
      return Array.isArray(want) && !want.includes(v);
    case 'contains_any':
      return (
        typeof v === 'string' &&
        Array.isArray(want) &&
        want.some((w) => typeof w === 'string' && fold(v).includes(fold(w)))
      );
  }
}
