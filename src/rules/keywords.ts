// The keyword table (Rule Language §2) as data: built-in facts, features and the published enum values.

export const UNKNOWN = 'unknown';
export const MONEY_OUT: readonly string[] = [
  'TRANSFER',
  'MFS_CASHOUT',
  'CARD_TXN',
  'BILL_PAY',
];

/** Top-level fields each event type carries (PS §7.3). Keys and built-ins read only these (Q-18). */
export const TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  TRANSFER: [
    'customer',
    'account_id',
    'amount',
    'rail',
    'device_id',
    'geo',
    'counterparty',
    'memo',
  ],
  MFS_CASHOUT: ['customer', 'account_id', 'amount', 'agent_id', 'geo', 'memo'],
  CARD_TXN: [
    'customer',
    'account_id',
    'amount',
    'card_id',
    'merchant',
    'entry_mode',
  ],
  BILL_PAY: ['customer', 'account_id', 'amount', 'biller_category'],
  LOGIN: ['customer', 'device_id', 'geo', 'success'],
  PASSWORD_RESET: ['customer', 'device_id', 'method'],
  DEVICE_CHANGE: ['customer', 'old_device_id', 'new_device_id'],
  SIM_SWAP: ['customer'],
  BENEFICIARY_ADD: ['customer', 'beneficiary'],
  SALARY_CREDIT: ['customer', 'account_id', 'amount', 'source'],
  REMITTANCE_IN: ['customer', 'account_id', 'amount', 'source_country'],
  ANALYST_VERDICT: ['ref_seq', 'verdict'],
};

export const BUILTINS: readonly string[] = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];

export const EVENT_FIELDS: readonly string[] = [
  'type',
  'amount',
  'account_id',
  'customer.id',
  'customer.segment',
  'customer.age_band',
  'customer.account_age_days',
  'customer.last_active_days',
  'customer.avg_monthly_out',
  'customer.home_geo',
  'geo',
  'device_id',
  'rail',
  'memo',
  'counterparty.account_id',
  'counterparty.bank',
  'counterparty.name',
  'counterparty.first_seen',
  'agent_id',
  'card_id',
  'merchant.id',
  'merchant.category',
  'merchant.country',
  'entry_mode',
  'biller_category',
  'source',
  'source_country',
  'success',
  'old_device_id',
  'new_device_id',
  'method',
  'beneficiary.account_id',
  'beneficiary.bank',
  'beneficiary.name',
  'ref_seq',
  'verdict',
].map((path) => `event.${path}`);

export type Agg =
  | 'count'
  | 'sum'
  | 'max'
  | 'mins_since'
  | `distinct:${string}`
  | `latest:${string}`;
export type Filter =
  'failed' | 'succeeded' | 'amount gte 10000' | 'amount lte 100' | 'new_payee';

/** One feature row: which earlier events count, under which key, in which window, and how they aggregate. */
export interface FeatureDef {
  types: readonly string[];
  key: string;
  agg: Agg;
  window?: number;
  /** The current event also counts if it qualifies. */
  inc?: boolean;
  filter?: Filter;
}

const OUT = MONEY_OUT;
const family = (
  name: string,
  windows: number[],
  def: Omit<FeatureDef, 'window'>,
) =>
  Object.fromEntries(
    windows.map((n) => [name.replace('{N}', String(n)), { ...def, window: n }]),
  );

export const FEATURES: Readonly<Record<string, FeatureDef>> = {
  'f.agents_90m': {
    types: ['MFS_CASHOUT'],
    key: 'account_id',
    window: 90,
    inc: true,
    agg: 'distinct:agent_id',
  },
  'f.bills_20m': {
    types: ['BILL_PAY'],
    key: 'account_id',
    window: 20,
    agg: 'count',
  },
  'f.card_30m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 30,
    agg: 'count',
  },
  'f.card_cnt_5m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 5,
    agg: 'count',
  },
  'f.card_count_10m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 10,
    agg: 'count',
  },
  'f.card_max_120m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 120,
    inc: true,
    agg: 'max',
  },
  'f.card_max_30m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 30,
    agg: 'max',
  },
  'f.card_txn_15m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 15,
    agg: 'count',
  },
  'f.cash_count_60m': {
    types: ['MFS_CASHOUT'],
    key: 'customer.id',
    window: 60,
    agg: 'count',
  },
  'f.cash_max_45m': {
    types: ['MFS_CASHOUT'],
    key: 'account_id',
    window: 45,
    agg: 'max',
  },
  'f.cashouts_10m': {
    types: ['MFS_CASHOUT'],
    key: 'account_id',
    window: 10,
    agg: 'count',
  },
  'f.cp_senders_30m': {
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    window: 30,
    inc: true,
    agg: 'distinct:account_id',
  },
  'f.cust_amt_60m': {
    types: ['TRANSFER', 'LOGIN'],
    key: 'customer.id',
    window: 60,
    agg: 'sum',
  },
  'f.dev_big_60m': {
    types: ['TRANSFER', 'MFS_CASHOUT'],
    key: 'device_id',
    window: 60,
    agg: 'count',
    filter: 'amount gte 10000',
  },
  'f.dev_fail_30m': {
    types: ['LOGIN'],
    key: 'device_id',
    window: 30,
    agg: 'count',
    filter: 'failed',
  },
  'f.dev_people_60m': {
    types: ['LOGIN', 'TRANSFER'],
    key: 'device_id',
    window: 60,
    agg: 'distinct:customer.id',
  },
  'f.devices_60m': {
    types: ['LOGIN'],
    key: 'customer.id',
    window: 60,
    agg: 'distinct:device_id',
  },
  'f.failed_25m': {
    types: ['LOGIN'],
    key: 'customer.id',
    window: 25,
    agg: 'count',
    filter: 'failed',
  },
  ...family('f.failed_logins_{N}m', [20, 30, 45, 60], {
    types: ['LOGIN'],
    key: 'customer.id',
    agg: 'count',
    filter: 'failed',
  }),
  'f.last_memo': { types: ['TRANSFER'], key: 'account_id', agg: 'latest:memo' },
  'f.last_out_memo': {
    types: ['TRANSFER', 'MFS_CASHOUT'],
    key: 'account_id',
    agg: 'latest:memo',
  },
  'f.last_reset_method': {
    types: ['PASSWORD_RESET'],
    key: 'customer.id',
    agg: 'latest:method',
  },
  'f.mins_since_device_change': {
    types: ['DEVICE_CHANGE'],
    key: 'customer.id',
    agg: 'mins_since',
  },
  'f.mins_since_fail': {
    types: ['LOGIN'],
    key: 'customer.id',
    agg: 'mins_since',
    filter: 'failed',
  },
  'f.mins_since_login': {
    types: ['LOGIN'],
    key: 'customer.id',
    agg: 'mins_since',
    filter: 'succeeded',
  },
  'f.mins_since_out': { types: OUT, key: 'account_id', agg: 'mins_since' },
  'f.mins_since_reset': {
    types: ['PASSWORD_RESET'],
    key: 'customer.id',
    agg: 'mins_since',
  },
  'f.mins_since_sim_swap': {
    types: ['SIM_SWAP'],
    key: 'customer.id',
    agg: 'mins_since',
  },
  'f.new_device': {
    types: ['DEVICE_CHANGE'],
    key: 'customer.id',
    agg: 'latest:new_device_id',
  },
  'f.out_cnt_60m': { types: OUT, key: 'account_id', window: 60, agg: 'count' },
  ...family('f.out_count_{N}m', [10, 15, 20, 25, 30], {
    types: OUT,
    key: 'account_id',
    agg: 'count',
  }),
  'f.out_new_sum_90m': {
    types: ['TRANSFER'],
    key: 'account_id',
    window: 90,
    agg: 'sum',
    filter: 'new_payee',
  },
  'f.out_sum_30m_inc': {
    types: OUT,
    key: 'account_id',
    window: 30,
    inc: true,
    agg: 'sum',
  },
  ...family('f.out_sum_{N}m', [15, 30, 60, 90], {
    types: OUT,
    key: 'account_id',
    agg: 'sum',
  }),
  'f.payers_60m': {
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    window: 60,
    agg: 'distinct:account_id',
  },
  'f.senders_15m': {
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    window: 15,
    inc: true,
    agg: 'distinct:account_id',
  },
  'f.senders_to_cp_60m': {
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    window: 60,
    inc: true,
    agg: 'distinct:account_id',
  },
  'f.small_card_10m': {
    types: ['CARD_TXN'],
    key: 'card_id',
    window: 10,
    agg: 'count',
    filter: 'amount lte 100',
  },
  'f.tr_max_60m': {
    types: ['TRANSFER'],
    key: 'account_id',
    window: 60,
    agg: 'max',
  },
};

/** Published enum values by the plain words the desk may use for them (RL §1.7), per event field. */
export const ENUMS: Readonly<Record<string, Readonly<Record<string, string>>>> =
  Object.fromEntries(
    Object.entries({
      'event.type': {
        login: 'LOGIN',
        'device change': 'DEVICE_CHANGE',
        'sim swap': 'SIM_SWAP',
        'password reset': 'PASSWORD_RESET',
        'beneficiary add': 'BENEFICIARY_ADD',
        transfer: 'TRANSFER',
        'mfs cash-out': 'MFS_CASHOUT',
        'card payment': 'CARD_TXN',
        'bill payment': 'BILL_PAY',
        'salary credit': 'SALARY_CREDIT',
        'incoming remittance': 'REMITTANCE_IN',
        'analyst verdict': 'ANALYST_VERDICT',
      },
      'event.customer.segment': Object.fromEntries(
        [
          'student',
          'salaried',
          'business',
          'elderly',
          'expat family',
          'general',
        ].flatMap((w) => {
          const code = w.toUpperCase().replace(' ', '_');
          return [w, `${w} customer`, `${w} customers`].map((p) => [p, code]);
        }),
      ),
      'event.customer.age_band': {
        '18-25': '18-25',
        '26-35': '26-35',
        '36-45': '36-45',
        '46-59': '46-59',
        '60+': '60+',
      },
      'event.rail': {
        npsb: 'NPSB',
        beftn: 'BEFTN',
        rtgs: 'RTGS',
        internal: 'INTERNAL',
      },
      'event.entry_mode': {
        online: 'ONLINE',
        pos: 'POS',
        'point of sale': 'POS',
      },
      'event.verdict': {
        fraud: 'FRAUD',
        legit: 'LEGIT',
        fraudulent: 'FRAUD',
        legitimate: 'LEGIT',
      },
    }).map(([fact, words]) => [
      fact,
      {
        ...Object.fromEntries(
          Object.values(words).map((code) => [code.toLowerCase(), code]),
        ),
        ...words,
      },
    ]),
  );
