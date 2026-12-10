import { readFileSync } from 'node:fs';
import { compile, parseText } from './compile.js';
import { BUILTINS, EVENT_FIELDS, FEATURES, UNKNOWN } from './keywords.js';
import type { Condition, Ruleset } from './types.js';

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'),
  ) as {
    id: string;
    text: string;
    compiled: unknown;
  }[];
const cases = [
  ...fixture('rule-texts.json'),
  ...fixture('rule-texts-2.json'),
  ...fixture('rule-texts-3.json'),
  ...fixture('rule-texts-4.json'),
];

const keywords = new Set([
  ...EVENT_FIELDS,
  ...BUILTINS,
  ...Object.keys(FEATURES),
]);

/** Any name outside the keyword table reads missing, so all such names compare equal; freeze defaults to false. */
function normalize(rule: {
  when: Condition;
  then: { freeze?: boolean };
  stop: boolean;
}) {
  const walk = (c: Condition): Condition =>
    'fact' in c
      ? { ...c, fact: keywords.has(c.fact) ? c.fact : UNKNOWN }
      : 'not' in c
        ? { not: walk(c.not) }
        : 'all' in c
          ? { all: c.all.map(walk) }
          : { any: c.any.map(walk) };
  return {
    when: walk(rule.when),
    then: { freeze: false, ...rule.then },
    stop: rule.stop,
  };
}

describe('parseText: desk English -> compiled rule', () => {
  it.each(cases)('$id', ({ text, compiled }) => {
    expect(normalize(parseText(text)!)).toEqual(
      normalize(compiled as Parameters<typeof normalize>[0]),
    );
  });
});

const night0 = JSON.parse(
  readFileSync(
    new URL('./fixtures/night0-rulesets.json', import.meta.url),
    'utf8',
  ),
) as Record<'R-1' | 'R-2', Ruleset>;

// RL §1.7, the official compilation of Night 0's R-2.
const ATO_02 = {
  id: 'R-ATO-02',
  when: {
    all: [
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      { fact: 'counterparty.is_new', op: 'eq', value: true },
      {
        any: [
          { fact: 'event.amount', op: 'gte', value: 50000 },
          { fact: 'f.out_count_10m', op: 'gte', value: 1 },
        ],
      },
    ],
  },
  then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
  stop: true,
};
const ATO_03 = {
  id: 'R-ATO-03',
  when: {
    all: [
      { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    ],
  },
  then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
  stop: false,
};

describe('compile: Night 0 rulesets', () => {
  it('R-1 (seq 1)', () => {
    expect(compile(night0['R-1'])).toEqual({
      ...night0['R-1'],
      rules: [ATO_02],
      skipped: [],
    });
  });

  it('R-2 (seq 5): the same rule said again in other words, plus R-ATO-03', () => {
    expect(compile(night0['R-2'])).toEqual({
      ...night0['R-2'],
      rules: [ATO_02, ATO_03],
      skipped: [],
    });
  });
});

describe('compile: ruleset fields (RL §1.2)', () => {
  const rule = (id: string, priority: number, enabled = true) => ({
    id,
    priority,
    enabled,
    text: 'If the amount is 1 Taka or more, approve it with no fraud reason and keep checking the rest.',
  });

  it('orders by priority, then id by code point; drops disabled rules', () => {
    const rules = [
      rule('b', 5),
      rule('B', 5),
      rule('a', 1),
      rule('R-9', 7),
      rule('R-10', 7),
      rule('off', 0, false),
    ];
    const ids = compile({
      version: 'v',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules,
    }).rules.map((r) => r.id);
    expect(ids).toEqual(['a', 'B', 'b', 'R-10', 'R-9']);
  });

  it('keeps a quoted value that holds outcome words as data', () => {
    const compiled = parseText(
      'If the memo the customer wrote on this payment contains any of these, ignoring case: "stop payment", "Hold It", decline it as a social engineering scam and keep checking the rest.',
    );
    expect(compiled).toEqual({
      when: {
        fact: 'event.memo',
        op: 'contains_any',
        value: ['stop payment', 'Hold It'],
      },
      then: {
        decision: 'DECLINE',
        reason: 'SOCIAL_ENGINEERING_SCAM',
        freeze: false,
      },
      stop: false,
    });
  });

  it('scopes "it is not the case that" to the next condition only', () => {
    const compiled = parseText(
      'If it is not the case that the amount is 500 Taka or more, and the card was used online, hold it for the analysts as card testing and keep checking the rest.',
    );
    expect(compiled?.when).toEqual({
      all: [
        { not: { fact: 'event.amount', op: 'gte', value: 500 } },
        { fact: 'event.entry_mode', op: 'eq', value: 'ONLINE' },
      ],
    });
  });

  it('skips a rule whose text has no outcome instead of failing the ruleset', () => {
    const compiled = compile({
      version: 'v',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'x',
          priority: 1,
          enabled: true,
          text: 'The amount is 5 or more.',
        },
      ],
    });
    expect(compiled).toMatchObject({ rules: [], skipped: ['x'] });
  });
});

describe('wording patterns', () => {
  const when = (text: string) => parseText(text)?.when;
  const leaf = (fact: string, op: string, value: unknown) => ({
    fact,
    op,
    value,
  });

  it('reads the outcome in any form of its words', () => {
    expect(
      parseText(
        'If the amount is 10 Taka or more, it must be declined giving no fraud reason, freezing the account. You should keep checking the rest.',
      )?.then,
    ).toEqual({ decision: 'DECLINE', reason: 'NONE', freeze: true });
    expect(
      parseText(
        'Put it on hold for the analysts as card testing when the card was used online, and keep checking the rest.',
      )?.then.decision,
    ).toBe('HOLD');
  });

  it('drops a lead-in before the condition', () => {
    const amount = leaf('event.amount', 'gte', 10);
    for (const lead of [
      'As long as',
      'Should',
      'For any event where',
      'This applies when',
    ])
      expect(
        when(
          `${lead} the amount is 10 Taka or more, approve it with no fraud reason and keep checking the rest.`,
        ),
      ).toEqual(amount);
  });

  it('joins a group to its items when the outcome sits between them', () => {
    expect(
      when(
        'Should two things both be true, hold it for the analysts as mule activity and keep checking the rest: the amount is 10 Taka or more; and it is sent by RTGS.',
      ),
    ).toEqual({
      all: [leaf('event.amount', 'gte', 10), leaf('event.rail', 'eq', 'RTGS')],
    });
  });

  it('lets a nested group run to the end of the list it is in', () => {
    expect(
      when(
        'If it is not the case that any one of these is true: the amount is 10 Taka or more; the card was used online; the merchant is "M-1", approve it with no fraud reason and keep checking the rest.',
      ),
    ).toEqual({
      not: {
        any: [
          leaf('event.amount', 'gte', 10),
          leaf('event.entry_mode', 'eq', 'ONLINE'),
          leaf('event.merchant.id', 'eq', 'M-1'),
        ],
      },
    });
  });

  it('keeps a comma-set phrase inside one condition rather than reading a fragment as an undefined fact', () => {
    expect(
      when(
        'If 3 or more different accounts sent transfers to the same payee account in the 15 minutes before this one, counting this transfer, hold it for the analysts as mule activity and keep checking the rest.',
      ),
    ).toEqual(leaf('f.senders_15m', 'gte', 3));
  });

  it('reads a boolean said as a statement, and an enum value said in plain words', () => {
    expect(
      when(
        'If this login worked, the customer is in the student segment, and the customer is aged 26 to 35, hold it for the analysts as an account takeover and keep checking the rest.',
      ),
    ).toEqual({
      all: [
        leaf('event.success', 'eq', true),
        leaf('event.customer.segment', 'eq', 'STUDENT'),
        leaf('event.customer.age_band', 'eq', '26-35'),
      ],
    });
  });

  it("a beneficiary add of any payee is not this payee's (undefined)", () => {
    expect(
      when(
        "If the customer's latest earlier beneficiary add, whichever payee it saved, was 5 minutes ago or less, hold it for the analysts as a social engineering scam and keep checking the rest.",
      ),
    ).toEqual(leaf(UNKNOWN, 'lte', 5));
  });
});
