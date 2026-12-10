// Built-in facts and features (RL §1.5-1.6) for the event that reaches the rule engine.
import {
  BUILTINS,
  FEATURES,
  MONEY_OUT,
  TYPE_FIELDS,
  type FeatureDef,
  type Filter,
} from './keywords.js';
import type {
  CompiledRuleset,
  Condition,
  Facts,
  NightHistory,
  Value,
} from './types.js';

type Ev = Readonly<Record<string, unknown>>;

const MINUTE = 60_000;
const DAY = 86_400_000;
const DHAKA = 6 * 3_600_000;

/** Every built-in fact and feature an enabled rule reads, null when missing; never event.* (PS §8.2). */
export function factsFor(
  ruleset: CompiledRuleset,
  event: object,
  history: NightHistory,
): Facts {
  const ev = event as Ev;
  const events = history.events as readonly Ev[];
  const facts: Facts = {};
  for (const rule of ruleset.rules) {
    for (const name of reads(rule.when)) {
      if (Object.hasOwn(facts, name)) continue;
      if (FEATURES[name]) facts[name] = feature(FEATURES[name], ev, events);
      else if (BUILTINS.includes(name))
        facts[name] = builtin(name, ev, history);
    }
  }
  return facts;
}

function* reads(c: Condition): Generator<string> {
  if ('fact' in c) yield c.fact;
  else if ('not' in c) yield* reads(c.not);
  else for (const child of 'all' in c ? c.all : c.any) yield* reads(child);
}

/** Value at a dotted path; arrays are not addressable (RL §1.5). */
export function pathGet(obj: unknown, path: string): unknown {
  let cur = obj;
  for (const k of path.split('.')) {
    if (
      cur === null ||
      typeof cur !== 'object' ||
      Array.isArray(cur) ||
      !Object.hasOwn(cur, k)
    )
      return undefined;
    cur = (cur as Ev)[k];
  }
  return cur;
}

/** A field the event's type carries (PS §7.3; Q-18: unlisted fields are ignored). */
function field(e: Ev, path: string): unknown {
  return TYPE_FIELDS[e.type as string]?.includes(path.split('.')[0])
    ? pathGet(e, path)
    : undefined;
}

const present = (v: unknown) => v !== undefined && v !== null;
const time = (e: Ev) => Date.parse(e.ts as string);
const amountOf = (e: Ev) => {
  const a = field(e, 'amount');
  return typeof a === 'number' ? a : undefined;
};

const FILTERS: Record<Filter, (e: Ev) => boolean> = {
  failed: (e) => field(e, 'success') === false,
  succeeded: (e) => field(e, 'success') === true,
  'amount gte 10000': (e) => (amountOf(e) ?? -Infinity) >= 10000,
  'amount lte 100': (e) => (amountOf(e) ?? Infinity) <= 100,
  new_payee: (e) => !present(field(e, 'counterparty.first_seen')),
};

function feature(def: FeatureDef, ev: Ev, events: readonly Ev[]): Value {
  const key = field(ev, def.key);
  if (!present(key)) return null;
  const t = time(ev);
  const from = def.window === undefined ? -Infinity : t - def.window * MINUTE;
  const counts = (e: Ev) =>
    def.types.includes(e.type as string) &&
    (!def.filter || FILTERS[def.filter](e));
  const hits = events.filter(
    (e) =>
      counts(e) && field(e, def.key) === key && time(e) >= from && time(e) <= t,
  );
  if (def.inc && counts(ev)) hits.push(ev);

  const last = hits.at(-1);
  const amounts = hits.map(amountOf).filter((a) => a !== undefined);
  if (def.agg === 'count') return hits.length;
  if (def.agg === 'sum') return amounts.reduce((sum, a) => sum + a, 0);
  if (def.agg === 'max') return amounts.length ? Math.max(...amounts) : null;
  if (def.agg === 'mins_since')
    return last ? Math.floor((t - time(last)) / MINUTE) : null;
  const [kind, path] = def.agg.split(':');
  if (kind === 'distinct')
    return new Set(hits.map((e) => field(e, path)).filter(present)).size;
  const v = last && field(last, path); // latest:<path>
  return typeof v === 'string' ||
    typeof v === 'number' ||
    typeof v === 'boolean'
    ? v
    : null;
}

function builtin(name: string, ev: Ev, history: NightHistory): Value {
  if (!MONEY_OUT.includes(ev.type as string)) return null;
  const t = time(ev);
  switch (name) {
    case 'account.balance':
      return history.balance;
    case 'txn.hour':
      return new Date(t + DHAKA).getUTCHours();
    case 'txn.geo_is_home': {
      const geo = field(ev, 'geo');
      const home = field(ev, 'customer.home_geo');
      return present(geo) && present(home) ? geo === home : null;
    }
    case 'txn.amount_pct_of_monthly_avg': {
      const amount = field(ev, 'amount');
      const avg = field(ev, 'customer.avg_monthly_out');
      if (!Number.isInteger(amount) || !Number.isInteger(avg)) return null;
      return Number(
        (BigInt(amount as number) * 100n) / BigInt(Math.max(1, avg as number)),
      );
    }
  }
  if (ev.type !== 'TRANSFER') return null;
  const payee = field(ev, 'counterparty.account_id');
  const firstSeen = field(ev, 'counterparty.first_seen');
  switch (name) {
    case 'counterparty.is_new':
      return firstSeen === null ? true : firstSeen === undefined ? null : false;
    case 'counterparty.first_seen_days': {
      const days =
        Math.floor((t + DHAKA) / DAY) -
        Math.floor(Date.parse(firstSeen as string) / DAY);
      return typeof firstSeen === 'string' && Number.isFinite(days)
        ? days
        : null;
    }
    case 'counterparty.confirmed_fraud':
      return present(payee)
        ? fraudPayees(history.events as readonly Ev[]).has(payee)
        : null;
    case 'counterparty.mins_since_beneficiary_add': {
      const customer = field(ev, 'customer.id');
      const added = history.events
        .map((e) => e as Ev)
        .filter(
          (e) =>
            e.type === 'BENEFICIARY_ADD' &&
            field(e, 'customer.id') === customer &&
            field(e, 'beneficiary.account_id') === payee,
        )
        .at(-1);
      return added && present(payee)
        ? Math.floor((t - time(added)) / MINUTE)
        : null;
    }
  }
  return null;
}

/** Payees named by a FRAUD verdict on a transfer processed before the verdict (PS §10.4). */
function fraudPayees(events: readonly Ev[]): Set<unknown> {
  const transfers = new Map<unknown, unknown>();
  const out = new Set<unknown>();
  for (const e of events) {
    if (e.type === 'TRANSFER')
      transfers.set(e.seq, field(e, 'counterparty.account_id'));
    else if (
      e.type === 'ANALYST_VERDICT' &&
      field(e, 'verdict') === 'FRAUD' &&
      transfers.has(field(e, 'ref_seq'))
    )
      out.add(transfers.get(field(e, 'ref_seq')));
  }
  return out;
}
