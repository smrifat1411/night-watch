import { readFileSync } from 'node:fs';
import { compile } from './compile.js';
import { evaluate } from './evaluate.js';
import { factsFor } from './facts.js';
import type { CompiledRuleset, Ruleset } from './types.js';

const customer = {
  id: 'C-113',
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1460,
  last_active_days: 1,
};
const at = (hhmmss: string, day = '10') => `2026-12-${day}T${hhmmss}+06:00`;

describe('Night 0 (P-03), seq 6', () => {
  const history = [
    { seq: 1, type: 'SESSION_START', ts: at('22:30:00') },
    {
      seq: 2,
      type: 'LOGIN',
      ts: at('22:40:00'),
      customer,
      device_id: 'D-ff02',
      geo: 'Dhaka',
      success: false,
    },
    {
      seq: 3,
      type: 'LOGIN',
      ts: at('23:03:00'),
      customer,
      device_id: 'D-ff02',
      geo: 'Dhaka',
      success: false,
    },
    { seq: 4, type: 'SIM_SWAP', ts: at('23:05:00'), customer },
    { seq: 5, type: 'RULES_UPDATE', ts: at('23:10:00') },
  ];
  const transfer = {
    seq: 6,
    type: 'TRANSFER',
    ts: at('23:20:00'),
    customer,
    account_id: 'A-113',
    amount: 15000,
    rail: 'NPSB',
    device_id: 'D-ff02',
    geo: 'Dhaka',
    memo: 'invest bonus',
    counterparty: {
      account_id: 'X-771',
      bank: 'Eastern Bank',
      name: 'Rakib Traders',
      first_seen: null,
    },
  };
  const ruleset = compile(
    JSON.parse(
      readFileSync(
        new URL('./fixtures/night0-rulesets.json', import.meta.url),
        'utf8',
      ),
    )['R-2'] as Ruleset,
  );

  it('echoes exactly the read-set of every enabled rule, no event.* fields', () => {
    const facts = factsFor(ruleset, transfer, {
      events: history,
      balance: 80000,
    });
    expect(Object.entries(facts)).toEqual([
      ['f.mins_since_sim_swap', 15],
      ['counterparty.is_new', true],
      ['f.out_count_10m', 0],
      ['f.failed_logins_45m', 2],
    ]);
  });

  it('holds by R-ATO-03', () => {
    const facts = factsFor(ruleset, transfer, {
      events: history,
      balance: 80000,
    });
    expect(evaluate(ruleset, transfer, facts)).toEqual({
      decision: 'HOLD',
      reasons: ['ACCOUNT_TAKEOVER'],
      matched: ['R-ATO-03'],
      freeze: false,
    });
  });
});

/** The facts a ruleset reading `names` gets for `event` after `events`. */
function factsOf(
  names: string[],
  event: object,
  events: object[] = [],
  balance: number | null = 0,
) {
  const ruleset: CompiledRuleset = {
    version: 't',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      {
        id: 'r',
        when: {
          all: names.map((fact) => ({ fact, op: 'is_missing', value: null })),
        },
        then: { decision: 'HOLD', reason: 'NONE', freeze: false },
        stop: false,
      },
    ],
    skipped: [],
  };
  return factsFor(ruleset, event, { events, balance });
}

const transfer = (seq: number, ts: string, extra: object = {}) => ({
  seq,
  type: 'TRANSFER',
  ts,
  customer,
  account_id: 'A-1',
  amount: 1000,
  rail: 'NPSB',
  device_id: 'D-1',
  geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null },
  ...extra,
});
const card = (seq: number, ts: string, amount: number) => ({
  seq,
  type: 'CARD_TXN',
  ts,
  customer,
  account_id: 'A-1',
  amount,
  card_id: 'K-1',
  merchant: { id: 'M', category: 'G', country: 'BD' },
  entry_mode: 'POS',
});
const login = (
  seq: number,
  ts: string,
  success: boolean,
  extra: object = {},
) => ({
  seq,
  type: 'LOGIN',
  ts,
  customer,
  device_id: 'D-1',
  geo: 'Dhaka',
  success,
  ...extra,
});

describe('features (RL §1.6)', () => {
  it('the six include-current keywords count this event; the rest do not', () => {
    expect(
      factsOf(
        [
          'f.senders_15m',
          'f.cp_senders_30m',
          'f.senders_to_cp_60m',
          'f.payers_60m',
        ],
        transfer(1, at('23:00:00')),
      ),
    ).toEqual({
      'f.senders_15m': 1,
      'f.cp_senders_30m': 1,
      'f.senders_to_cp_60m': 1,
      'f.payers_60m': 0,
    });
    expect(
      factsOf(
        ['f.card_max_120m', 'f.card_max_30m'],
        card(1, at('23:00:00'), 500),
      ),
    ).toEqual({ 'f.card_max_120m': 500, 'f.card_max_30m': null });
    const earlier = { ...card(1, at('23:00:00'), 2000) };
    expect(
      factsOf(
        ['f.out_sum_30m_inc', 'f.out_sum_30m'],
        card(2, at('23:10:00'), 3000),
        [earlier],
      ),
    ).toEqual({ 'f.out_sum_30m_inc': 5000, 'f.out_sum_30m': 2000 });
  });

  it('payers_60m excludes and senders_to_cp_60m includes the current sender', () => {
    const now = transfer(2, at('23:10:00'), { account_id: 'A-2' });
    expect(
      factsOf(['f.payers_60m', 'f.senders_to_cp_60m'], now, [
        transfer(1, at('23:00:00')),
      ]),
    ).toEqual({ 'f.payers_60m': 1, 'f.senders_to_cp_60m': 2 });
  });

  it('a key the current event lacks makes even a count null', () => {
    expect(
      factsOf(
        ['f.dev_fail_30m', 'counterparty.is_new', 'f.payers_60m'],
        card(1, at('23:00:00'), 50),
      ),
    ).toEqual({
      'f.dev_fail_30m': null,
      'counterparty.is_new': null,
      'f.payers_60m': null,
    });
  });

  it('windows include both ends; minutes since are floored', () => {
    const now = transfer(9, at('23:20:00'));
    expect(
      factsOf(['f.failed_logins_45m'], now, [
        login(1, at('22:34:59'), false),
        login(2, at('22:35:00'), false),
      ]),
    ).toEqual({ 'f.failed_logins_45m': 1 });
    expect(
      factsOf(['f.mins_since_sim_swap'], now, [
        { seq: 1, type: 'SIM_SWAP', ts: at('23:05:01'), customer },
      ]),
    ).toEqual({ 'f.mins_since_sim_swap': 14 });
  });

  it('a listed type without the key never counts (MFS cash-outs carry no device)', () => {
    const cashout = {
      seq: 1,
      type: 'MFS_CASHOUT',
      ts: at('23:00:00'),
      customer,
      account_id: 'A-1',
      amount: 20000,
      agent_id: 'G',
      geo: 'Dhaka',
      device_id: 'D-1',
    };
    expect(
      factsOf(['f.dev_big_60m'], transfer(2, at('23:10:00')), [
        cashout,
        transfer(1, at('23:05:00'), { amount: 10000 }),
      ]),
    ).toEqual({ 'f.dev_big_60m': 1 });
  });

  it('f.cust_amt_60m sums earlier transfers only (logins carry no amount)', () => {
    const cashout = {
      seq: 2,
      type: 'MFS_CASHOUT',
      ts: at('23:01:00'),
      customer,
      account_id: 'A-1',
      amount: 9000,
      agent_id: 'G',
      geo: 'Dhaka',
    };
    const events = [
      transfer(1, at('23:00:00'), { amount: 5000 }),
      cashout,
      login(3, at('23:02:00'), true, { amount: 7 }),
    ];
    expect(
      factsOf(['f.cust_amt_60m'], transfer(4, at('23:10:00')), events),
    ).toEqual({ 'f.cust_amt_60m': 5000 });
  });

  it('f.last_memo takes the latest earlier transfer, never an older memo', () => {
    const events = [
      transfer(1, at('23:00:00'), { memo: 'gift' }),
      transfer(2, at('23:01:00')),
    ];
    expect(
      factsOf(['f.last_memo'], transfer(3, at('23:02:00')), events),
    ).toEqual({ 'f.last_memo': null });
  });

  it('distinct values of different types differ', () => {
    const events = [
      login(1, at('23:00:00'), true, { device_id: '1' }),
      login(2, at('23:01:00'), true, { device_id: 1 }),
      login(3, at('23:02:00'), true, { device_id: 1 }),
    ];
    expect(
      factsOf(['f.devices_60m'], transfer(4, at('23:10:00')), events),
    ).toEqual({ 'f.devices_60m': 2 });
  });
});

describe('built-in facts (RL §1.5)', () => {
  it('reads the Dhaka clock and calendar', () => {
    const now = transfer(1, at('00:10:00', '11'), {
      counterparty: {
        account_id: 'X-9',
        bank: 'B',
        name: 'N',
        first_seen: '2026-12-10',
      },
    });
    expect(
      factsOf(
        ['txn.hour', 'counterparty.first_seen_days', 'counterparty.is_new'],
        now,
      ),
    ).toEqual({
      'txn.hour': 0,
      'counterparty.first_seen_days': 1,
      'counterparty.is_new': false,
    });
  });

  it('computes the percentage with integers; geo_is_home is exact and only where a geo is carried', () => {
    const now = transfer(1, at('23:00:00'), {
      amount: 29,
      geo: 'Rajshahi ',
      customer: { ...customer, avg_monthly_out: 100 },
    });
    expect(
      factsOf(
        ['txn.amount_pct_of_monthly_avg', 'txn.geo_is_home', 'account.balance'],
        now,
        [],
        4200,
      ),
    ).toEqual({
      'txn.amount_pct_of_monthly_avg': 29,
      'txn.geo_is_home': false,
      'account.balance': 4200,
    });
    expect(factsOf(['txn.geo_is_home'], card(1, at('23:00:00'), 50))).toEqual({
      'txn.geo_is_home': null,
    });
  });

  it('marks a payee from a FRAUD verdict on an earlier transfer, never ahead of it', () => {
    const verdict = (seq: number, ref_seq: number) => ({
      seq,
      type: 'ANALYST_VERDICT',
      ts: at(`23:0${seq}:00`),
      ref_seq,
      verdict: 'FRAUD',
    });
    expect(
      factsOf(['counterparty.confirmed_fraud'], transfer(5, at('23:10:00')), [
        transfer(1, at('23:00:00')),
        verdict(2, 1),
      ]),
    ).toEqual({
      'counterparty.confirmed_fraud': true,
    });
    expect(
      factsOf(['counterparty.confirmed_fraud'], transfer(5, at('23:10:00')), [
        verdict(2, 3),
        transfer(3, at('23:03:00')),
      ]),
    ).toEqual({
      'counterparty.confirmed_fraud': false,
    });
  });

  it('minutes since this customer last added this payee as a beneficiary', () => {
    const add = (seq: number, ts: string) => ({
      seq,
      type: 'BENEFICIARY_ADD',
      ts,
      customer,
      beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' },
    });
    const events = [add(1, at('23:00:00')), add(2, at('23:10:00'))];
    expect(
      factsOf(
        ['counterparty.mins_since_beneficiary_add'],
        transfer(3, at('23:25:59')),
        events,
      ),
    ).toEqual({ 'counterparty.mins_since_beneficiary_add': 15 });
  });
});
