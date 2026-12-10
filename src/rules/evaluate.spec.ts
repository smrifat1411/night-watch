import { combineDecision, combineReasons, evaluate } from './evaluate.js';
import type {
  CompiledRule,
  CompiledRuleset,
  Condition,
  Decision,
  Reason,
} from './types.js';

const rule = (
  id: string,
  when: Condition,
  decision: Decision = 'HOLD',
  reason: Reason = 'NONE',
  stop = false,
  freeze = false,
): CompiledRule => ({
  id,
  when,
  then: { decision, reason, freeze },
  stop,
});
const ruleset = (...rules: CompiledRule[]): CompiledRuleset => ({
  version: 't',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules,
  skipped: [],
});
const matches = (when: Condition, event: object, facts = {}) =>
  evaluate(ruleset(rule('r', when)), event, facts).matched.length === 1;

describe('conditions (RL §1.3-1.4)', () => {
  const event = { type: 'TRANSFER', amount: 7000, memo: '', items: [{ a: 1 }] };
  it.each<[string, Condition, boolean]>([
    [
      'neq on a missing fact is false',
      { fact: 'event.rail', op: 'neq', value: 'X' },
      false,
    ],
    [
      'not_in on a missing fact is false',
      { fact: 'event.rail', op: 'not_in', value: ['X'] },
      false,
    ],
    [
      'not over a missing leaf is true',
      { not: { fact: 'event.rail', op: 'eq', value: 'X' } },
      true,
    ],
    [
      'a boolean never equals the number 1',
      { fact: 'counterparty.is_new', op: 'eq', value: 1 },
      false,
    ],
    [
      'neq across types is false',
      { fact: 'counterparty.is_new', op: 'neq', value: 1 },
      false,
    ],
    [
      'not_in with elements of another type is true',
      { fact: 'event.amount', op: 'not_in', value: ['7000'] },
      true,
    ],
    [
      'the string "7000" is not the number 7000',
      { fact: 'event.amount', op: 'eq', value: '7000' },
      false,
    ],
    ['in [] is false', { fact: 'event.amount', op: 'in', value: [] }, false],
    [
      'not_in [] is true on a present fact',
      { fact: 'event.amount', op: 'not_in', value: [] },
      true,
    ],
    [
      'contains_any [] is false',
      { fact: 'event.memo', op: 'contains_any', value: [] },
      false,
    ],
    [
      '"" matches a present empty memo',
      { fact: 'event.memo', op: 'contains_any', value: [''] },
      true,
    ],
    [
      '"" never matches a missing value',
      { fact: 'event.geo', op: 'contains_any', value: [''] },
      false,
    ],
    ['all [] is true', { all: [] }, true],
    ['any [] is false', { any: [] }, false],
    [
      'comparison needs a number',
      { fact: 'event.memo', op: 'gte', value: 0 },
      false,
    ],
    [
      'array elements cannot be addressed',
      { fact: 'event.items.0.a', op: 'is_missing', value: null },
      true,
    ],
    [
      'an undefined name is missing',
      { fact: 'unknown', op: 'is_missing', value: null },
      true,
    ],
    [
      'is_missing on a present empty string is false',
      { fact: 'event.memo', op: 'is_missing', value: null },
      false,
    ],
    [
      'booleans from facts',
      { fact: 'counterparty.is_new', op: 'in', value: [true] },
      true,
    ],
  ])('%s', (_, when, expected) => {
    expect(matches(when, event, { 'counterparty.is_new': true })).toBe(
      expected,
    );
  });

  it('contains_any folds case after NFC on both sides; eq stays exact', () => {
    const nfd = { memo: 'CAFÉ bill' };
    expect(
      matches({ fact: 'event.memo', op: 'contains_any', value: ['café'] }, nfd),
    ).toBe(true);
    expect(
      matches({ fact: 'event.memo', op: 'eq', value: 'CAFÉ bill' }, nfd),
    ).toBe(false);
  });
});

describe('evaluate (RL §1.2, PS §10.2)', () => {
  const yes: Condition = { all: [] };
  const no: Condition = { any: [] };

  it('a matching stop rule ends evaluation; a stop rule that does not match has no effect', () => {
    const rs = ruleset(
      rule('a', no, 'DECLINE', 'CARD_TESTING', true),
      rule('b', yes, 'HOLD', 'MULE_ACTIVITY', true),
      rule('c', yes, 'DECLINE'),
    );
    expect(evaluate(rs, {}, {})).toEqual({
      decision: 'HOLD',
      reasons: ['MULE_ACTIVITY'],
      matched: ['b'],
      freeze: false,
    });
  });

  it('no match gives the default', () => {
    const rs = {
      ...ruleset(rule('a', no)),
      default: { decision: 'HOLD', reason: 'MULE_ACTIVITY' },
    } as CompiledRuleset;
    expect(evaluate(rs, {}, {})).toEqual({
      decision: 'HOLD',
      reasons: ['MULE_ACTIVITY'],
      matched: [],
      freeze: false,
    });
  });

  it('freezes when the final decision is DECLINE and any matched DECLINE rule freezes', () => {
    const rs = ruleset(
      rule('a', yes, 'HOLD', 'ACCOUNT_TAKEOVER'),
      rule('b', yes, 'DECLINE', 'ACCOUNT_TAKEOVER', false, true),
      rule('c', yes, 'DECLINE', 'NONE'),
    );
    expect(evaluate(rs, {}, {})).toEqual({
      decision: 'DECLINE',
      reasons: ['ACCOUNT_TAKEOVER'],
      matched: ['a', 'b', 'c'],
      freeze: true,
    });
  });
});

describe('combiners', () => {
  const r = (decision: Decision, reason: Reason) =>
    rule('x', { all: [] }, decision, reason);

  it('Q-1: the most severe matched decision wins', () => {
    expect(
      combineDecision(
        [r('APPROVE', 'NONE'), r('DECLINE', 'NONE'), r('HOLD', 'NONE')],
        'APPROVE',
      ),
    ).toBe('DECLINE');
    expect(combineDecision([r('APPROVE', 'NONE')], 'HOLD')).toBe('APPROVE');
    expect(combineDecision([], 'HOLD')).toBe('HOLD');
  });

  it('Q-2 (a): matched reasons in order, NONE and repeats dropped', () => {
    const matched = [
      r('HOLD', 'NONE'),
      r('HOLD', 'MULE_ACTIVITY'),
      r('DECLINE', 'CARD_TESTING'),
      r('HOLD', 'MULE_ACTIVITY'),
    ];
    expect(combineReasons(matched, 'NONE')).toEqual([
      'MULE_ACTIVITY',
      'CARD_TESTING',
    ]);
    expect(combineReasons([r('APPROVE', 'NONE')], 'MULE_ACTIVITY')).toEqual([
      'NONE',
    ]);
    expect(combineReasons([], 'NONE')).toEqual(['NONE']);
  });

  it('only rules with the winning decision give reasons', () => {
    const ruleset = {
      version: 'v',
      default: { decision: 'APPROVE' as const, reason: 'NONE' as const },
      rules: [
        rule('H', { all: [] }, 'HOLD', 'MULE_ACTIVITY'),
        rule('D', { all: [] }, 'DECLINE', 'CARD_TESTING'),
        rule('N', { all: [] }, 'DECLINE', 'NONE'),
      ],
      skipped: [],
    };
    const res = evaluate(ruleset, {}, {});
    expect(res.decision).toBe('DECLINE');
    expect(res.reasons).toEqual(['CARD_TESTING']);
    expect(res.matched).toEqual(['H', 'D', 'N']);
  });
});
