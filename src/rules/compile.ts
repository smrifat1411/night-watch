// English rule text -> compiled rule (RL §1.1-1.2), driven by the desk's conventions (RL §1.7) and the keyword
// table (RL §2). A phrase the table does not define becomes a leaf on a missing fact, never a failure (RL §1.1).
import { ENUMS, FEATURES, UNKNOWN, type Agg, type Filter } from './keywords.js';
import type {
  CompiledRule,
  CompiledRuleset,
  Condition,
  Decision,
  Op,
  Reason,
  Ruleset,
  Value,
} from './types.js';

export function compile(ruleset: Ruleset): CompiledRuleset {
  const rules: CompiledRule[] = [];
  const skipped: string[] = [];
  const ordered = ruleset.rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || byCodePoint(a.id, b.id));
  for (const { id, text } of ordered) {
    const rule = parseText(text);
    if (rule) rules.push({ id, ...rule });
    else skipped.push(id);
  }
  return { version: ruleset.version, default: ruleset.default, rules, skipped };
}

function byCodePoint(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

const REASONS: Record<string, Reason> = {
  'account takeover': 'ACCOUNT_TAKEOVER',
  'mule activity': 'MULE_ACTIVITY',
  'social engineering scam': 'SOCIAL_ENGINEERING_SCAM',
  'card testing': 'CARD_TESTING',
  'dormant reactivation': 'DORMANT_REACTIVATION',
};
const DECISION =
  /\b(?:(approve|hold|decline) (?:it|this(?: one| payment| event)?|the (?:payment|transfer|event))|(?:put|keep) (?:it|this|the payment) on (hold)|(?:it|this|the payment) goes on (hold)|(?:it )?(?:(?:should|must|will|is to) be|is|gets?|should it be) (approved|held|declined))\b(?: for (?:the )?analysts?)?/;
const DECISIONS: Record<string, Decision> = {
  a: 'APPROVE',
  h: 'HOLD',
  d: 'DECLINE',
};
const REASON =
  /\b(?:as (?:an? )?(account takeover|mule activity|social engineering scam|card testing|dormant reactivation)|(?:(?:with|for|giving|and give)\s+)?no fraud reason)\b/;
const FREEZE =
  /\bfreez(?:e|ing) (?:the|their|this) account\b|\b(?:the|their|this) account (?:is|is to be|will be|should be) frozen\b/;
const STOP = /\b(?:don't|do not) check any (?:further|more) rules\b/;
const CONTINUE = /\bkeep checking the rest(?: of the rules)?\b/;
const GLUE = String.raw`(?:[\s.,;:]|\b(?:and|but|then|(?:once|when) (?:that|it) (?:matches|holds)|after that|afterwards|as well|for (?:the )?analysts?|in that case|if so|either way|treat it|the outcome is|you|when you see (?:both|all|them|that|it)|(?:you|it) should)\b)`;
/** How a condition may be introduced: "If …", "Should …", "As long as …", "This applies when …". */
const LEAD_IN =
  /^(?:(?:this|it|the rule) (?:applies|matches) |only )?(?:if|when|whenever|where|any time|(?:as|so) long as|in (?:situations|cases) where|provided(?: that)?|in case|in the event that|the condition is(?: that)?|should|(?:for )?(?:every|each|any) (?:event|payment|transfer) (?:where|in which|for which)|check whether|watch for)\b\s*/;

const TYPE_NOUN = String.raw`(?:an? )?(?:outgoing payment|transfer|mfs cash-out|card payment|bill payment|login|sim swap|device change|password reset|beneficiary add|salary credit|incoming remittance|analyst verdict)s?`;
const TYPE_LIST = new RegExp(
  String.raw`\b${TYPE_NOUN}(?:, ${TYPE_NOUN})*,? (?:or|and) ${TYPE_NOUN}\b`,
  'g',
);
const NUMBERS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const COUNT = String.raw`(?:two|three|four|five|six|seven|eight|nine|ten|\d+)`;
const GROUP = new RegExp(
  String.raw`^(?:(?:all|any|any one|each|either|both|one or more|at least one) of (?:these|the following|(?:the )?(?:following )?${COUNT} things)|all ${COUNT} of (?:these|the following)|(?:the )?${COUNT} things|the following)\b`,
);
const NESTED_GROUP = new RegExp(
  String.raw`(?:^|\b(?:or|and|either|both|that)\s+|[,;:]\s*)(?:(?:all|any|any one|each|one or more|at least one) of (?:these|the following|(?:the )?(?:following )?${COUNT} things)|all ${COUNT} of (?:these|the following)|(?:the )?${COUNT} things)\b[^:.]*[:.]`,
);
const STRUCTURE =
  /^(?:both|either|it(?: is|'s) not the case|(?:all|any|any one|none) of)\b/;
const BOUND =
  /\b(at least|no more than|more than|less than) (-?\d+)|(?<![\w-])(-?\d+)((?: (?:taka|minutes?|days?|hours?|times?))*(?: ago)?) ([⊕⊖])/g;
const BOUND_OPS: Record<string, Op> = {
  'at least': 'gte',
  'no more than': 'lte',
  'more than': 'gt',
  'less than': 'lt',
  '⊕': 'gte',
  '⊖': 'lte',
};
/** A subject left out: "2 or more in the 30 minutes before this one", "less than 10 minutes ago". */
const ELIDED =
  /^(?:but |and )?(?:to |was |were )?#(?: taka| times)?(?: minutes? ago| in the (\d+) minutes before (?:this|it)(?: event| one)?)?$/;
const UNITS = String.raw`((?: (?:taka|minutes?|days?|hours?))*(?: ago)?)`;
const BOUND_TEXT = String.raw`(?:(?:at least|no more than|more than|less than) -?\d+(?: (?:taka|minutes?|days?|hours?|times?))*(?: ago)?|-?\d+(?: (?:taka|minutes?|days?|hours?|times?))*(?: ago)? [⊕⊖])`;
const RANGE = new RegExp(
  String.raw`(^|[;,:]\s*|\band\s+)((?:(?!\band\b)[^;,:])*?)(${BOUND_TEXT}) but (?=${BOUND_TEXT})`,
  'g',
);

const BOOLEANS = [
  'event.success',
  'counterparty.is_new',
  'counterparty.confirmed_fraud',
  'txn.geo_is_home',
];

/** Whole-leaf statements with no comparison word (Q-13). */
const STATEMENTS: [RegExp, string][] = [
  [
    /^it(?:'s| is) a transfer to (?:a |the )?(?:new payee|payee\b.*\bnever (?:paid|sent to)\b.*)$|^the payee is new$/,
    'counterparty.is_new',
  ],
  [
    /^(?:the )?(?:bank's )?analysts have confirmed (?:this|the) payee as a fraudster$|^(?:this|the) payee (?:has been|was) confirmed as a fraudster\b.*$/,
    'counterparty.confirmed_fraud',
  ],
];

/** Phrases that name one keyword whatever else the subject says; checked before features. */
const SPECIFIC: [RegExp, string][] = [
  [/\bcould (?:still )?spend\b|\bavailable balance\b/, 'account.balance'],
  [/\bhour\b/, 'txn.hour'],
  [/\bpercent/, 'txn.amount_pct_of_monthly_avg'],
  [
    /\b(?:whether|made in|happened in)\b.*\b(?:usual|home)\b/,
    'txn.geo_is_home',
  ],
  [
    /\bfirst paid\b.*\bdays?\b|\bdays?\b.*\bfirst paid\b/,
    'counterparty.first_seen_days',
  ],
  [
    /^(?!.*\bin this event\b)(?=.*\b(?:this|the|same) payee\b).*(?:\badded\b.*\bbeneficiary\b|\bbeneficiary add)/,
    'counterparty.mins_since_beneficiary_add',
  ],
  [/\bfraudster\b/, 'counterparty.confirmed_fraud'],
  [/\bfirst seen\b/, UNKNOWN], // not in the keyword table: "device first seen 2 days ago" is no device field
  [/\banalysts? (?:found|judged|ruled|decided)\b/, 'event.verdict'],
  [
    /\bsequence number\b|\bverdict (?:concerns|is about|refers to)\b/,
    'event.ref_seq',
  ],
];

/** Words that only a feature (a value over the night's history) uses. */
const FEATURE_CUE =
  /\b(?:in|during) the (?:last )?\d+ minutes\b|\b(?:latest|earlier|already|previous|most recent|total|sum|largest|biggest|highest|maximum|swapped|failed|logged in|minutes)\b|\bnumber of different\b|\b(?:transfers|logins|cash-outs|card payments|bill payments|outgoing payments?)\b/;

/** Event fields and the remaining built-ins, most specific first. Bare nouns match only the whole subject. */
const FIELDS: [RegExp, string][] = [
  [
    /\b(?:event type|type of (?:this |the )?event|event's type|kind of event)\b/,
    'event.type',
  ],
  [/\bsaved payee's bank\b|\bbeneficiary's bank\b/, 'event.beneficiary.bank'],
  [/\bsaved payee's name\b|\bbeneficiary's name\b/, 'event.beneficiary.name'],
  [
    /\b(?:saved|added) as a (?:payee|beneficiary)\b|\bbeneficiary's account\b/,
    'event.beneficiary.account_id',
  ],
  [/\bpayee's bank\b|\bbank of the payee\b/, 'event.counterparty.bank'],
  [/\bpayee's name\b|\bname of the payee\b/, 'event.counterparty.name'],
  [/\bfirst paid\b/, 'event.counterparty.first_seen'],
  [
    /\bpayee (?:is|was) new\b|\bnew payee\b|\bnever paid\b/,
    'counterparty.is_new',
  ],
  [
    /\bpayee's account\b|\bpayee account\b|\baccount of the payee\b/,
    'event.counterparty.account_id',
  ],
  [/\bdevice before\b|\bold device\b/, 'event.old_device_id'],
  [/\bdevice after\b|\bnew device\b/, 'event.new_device_id'],
  [/\bdevice used\b|^(?:the |this )?device(?: id)?$/, 'event.device_id'],
  [/\bsegment\b/, 'event.customer.segment'],
  [/\bage band\b|\baged\b/, 'event.customer.age_band'],
  [/\bopened\b|\baccount age\b/, 'event.customer.account_age_days'],
  [/\blast active\b/, 'event.customer.last_active_days'],
  [/\baverage monthly\b/, 'event.customer.avg_monthly_out'],
  [
    /\busual (?:city|district|place)\b|\bhome (?:city|district|geo)\b/,
    'event.customer.home_geo',
  ],
  [/\bwas made\b|\bplace\b|\bwhere\b|\blocation\b/, 'event.geo'],
  [/\brail\b|\b(?:sent|went) (?:by|over|through|via)\b/, 'event.rail'],
  [/\bmemo\b/, 'event.memo'],
  [/\bagent\b/, 'event.agent_id'],
  [/\bentry mode\b|\bcard was used\b/, 'event.entry_mode'],
  [
    /\bmerchant's category\b|\bmerchant category\b|\bmerchant sells\b/,
    'event.merchant.category',
  ],
  [/\bmerchant's country\b|\bmerchant country\b/, 'event.merchant.country'],
  [/^(?:the |this )?merchant(?:'s id| id)?$/, 'event.merchant.id'],
  [
    /^(?:the |this )?card(?: (?:that was )?used)?(?:'s id| id)?$/,
    'event.card_id',
  ],
  [/\bbill\b|\bbiller\b/, 'event.biller_category'],
  [/\bremittance\b/, 'event.source_country'],
  [
    /\bsalary was paid by\b|\b(?:paid|source of) the salary\b|\bsalary (?:source|payer)\b/,
    'event.source',
  ],
  [/\blog ?in\b|\bworked\b|\bsucceeded\b/, 'event.success'],
  [/\bmethod\b|\bpassword\b/, 'event.method'],
  [/\bverdict\b/, 'event.verdict'],
  [
    /\bown account\b|\baccount at the bank\b|^(?:the |this )?account(?: id)?$/,
    'event.account_id',
  ],
  [
    /^(?:the |this )?(?:(?:payment|transfer|event)'s )?amount(?: of (?:this|the) (?:payment|transfer|event|one))?$/,
    'event.amount',
  ],
  [/^(?:the |this )?customer(?:'s id| id)?$/, 'event.customer.id'],
];

const ENUM_PHRASES = Object.entries(ENUMS)
  .flatMap(([fact, words]) =>
    Object.entries(words).map(([phrase, code]) => ({ fact, phrase, code })),
  )
  .sort((a, b) => b.phrase.length - a.phrase.length);

type Rule = Omit<CompiledRule, 'id'>;

/** One rule text -> its condition, outcome and stop flag; null if the text cannot be read. */
export function parseText(text: string): Rule | null {
  const quotes: string[] = [];
  const s = text
    .replace(
      /"([^"]*)"|“([^”]*)”/g,
      (_, a?: string, b?: string) => `⟦${quotes.push(a ?? b ?? '') - 1}⟧`,
    )
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/\baged 60 or more\b/g, 'aged 60+') // RL §1.7: "aged 60 or more" names the band "60+"
    .replace(/\baged (\d+) to (\d+)\b/g, 'aged $1-$2')
    .replace(
      / (?:is in|belongs to) the ([a-z ]+?) segment\b/g,
      "'s segment is $1",
    )
    .replace(
      / (?:is in|belongs to) the (\d+(?:-\d+|\+)) age band\b/g,
      "'s age band is $1",
    )
    .replace(
      /\bsent (?:on|over|via|through|by) the (npsb|beftn|rtgs|internal) rail\b/g,
      'sent by $1',
    )
    .replace(/\(\d\)\s*/g, '') // "(1) …; (2) …": item numbers
    .replace(/ or more\b/g, ' ⊕')
    .replace(/ or less\b/g, ' ⊖')
    .replace(/\bmissing or null\b/g, 'missing_or_null')
    .replace(/\bcity or district\b/g, 'city/district')
    .replace(TYPE_LIST, (m) => m.replace(/,? (?:or|and) |, /g, '/'));

  const verb = DECISION.exec(s);
  const reason = REASON.exec(s);
  if (!verb || !reason) return null;
  const outcome = new RegExp(
    [DECISION, REASON, FREEZE, STOP, CONTINUE].map((r) => r.source).join('|'),
    'g',
  );
  const condition = s
    .replace(outcome, '\0')
    .split('\0')
    .map((part) => {
      let p = part.replace(new RegExp(`^${GLUE}+|${GLUE}+$`, 'g'), '');
      while (LEAD_IN.test(p)) p = p.replace(LEAD_IN, '');
      return p;
    })
    .filter(Boolean)
    // "Should three things all be true, decline it …: A; B; C" puts the outcome between a group and its items.
    .reduce((acc, p) =>
      GROUP.test(acc) && acc.search(/[:.](?:\s|$)/) < 0
        ? `${acc}: ${p}`
        : `${acc}, and ${p}`,
    );

  const cond = new Map<string, Condition | null>();
  const items = new Map<string, Condition | null>();

  const clean = (t: string) =>
    t
      .replace(/^[\s.,;:]+|[\s.,;:]+$/g, '')
      .replace(
        /^(?:(?:and|or|then|also|plus)\s+|on top of (?:both of |all of )?(?:those|that|these|this|them),?\s+)+/,
        '',
      )
      .trim();

  function parseCond(raw: string): Condition | null {
    const t = clean(raw);
    if (!cond.has(t)) {
      cond.set(t, null); // guards against re-entry on the same text
      const group = parseGroup(t);
      if (group !== undefined) cond.set(t, group);
      else {
        const list = splitList(t, 'all');
        cond.set(t, !list ? null : list.length === 1 ? list[0] : { all: list });
      }
    }
    return cond.get(t)!;
  }

  /** "three things: …", "any one of these is true: …", "either of two things is true. The first: …". */
  function parseGroup(t: string): Condition | null | undefined {
    if (/^all of an empty list of conditions\b/.test(t)) return { all: [] };
    if (/^any (?:one )?of an empty list of conditions\b/.test(t))
      return { any: [] };
    if (!GROUP.test(t)) return undefined;
    const at = t.search(/[:.](?:\s|$)/);
    if (at < 0) return null;
    const intro = t.slice(0, at);
    const body = t.slice(at + 1).trim();
    const kind = /^(?:either|any|one or more|at least one)\b/.test(intro)
      ? 'any'
      : 'all';
    const word = new RegExp(`\\b${COUNT}\\b`).exec(intro)?.[0];
    const count = word ? (NUMBERS[word] ?? Number(word)) : undefined;
    let list: Condition[] | null;
    if (/^(?:the )?first\b/.test(body)) {
      const parts = body
        .split(
          /(?:^|[.;]\s*)(?:the )?(?:first|second|third|fourth|fifth|sixth)\b(?: is(?: that)?)?[,:]?\s*/,
        )
        .filter((p) => p.trim());
      const parsed = parts.map(parseCond);
      list = parsed.every(Boolean) ? (parsed as Condition[]) : null;
    } else list = splitList(body, kind, count);
    return list && (kind === 'all' ? { all: list } : { any: list });
  }

  /**
   * Splits a spoken list into conditions. Of the splits whose every item reads as a condition, takes the one with
   * the fewest undefined facts (a stray fragment of a phrase reads as an undefined one), then the finest.
   */
  function splitList(
    t: string,
    kind: 'all' | 'any',
    count?: number,
  ): Condition[] | null {
    // "was more than 0 minutes ago but no more than 30 minutes ago": a range on one subject is two leaves.
    if (kind === 'all') t = t.replace(RANGE, '$1$2$3 and $2');
    const sep =
      kind === 'all'
        ? /\s*[;,]\s*(?:and\s+)?|\s+(?:and|but)\s+/g
        : /\s*[;,]\s*(?:or\s+)?|\s+or\s+/g;
    const ps = pieces(t, sep);
    const n = ps.length;
    const text = (i: number, j: number) => t.slice(ps[i][0], ps[j - 1][1]);
    type Split = {
      items: Condition[];
      texts: string[];
      unknown: number;
    } | null;
    const memo = new Map<string, Split>();
    const solve = (i: number, k?: number): Split => {
      if (i === n)
        return k === undefined || k === 0
          ? { items: [], texts: [], unknown: 0 }
          : null;
      if (k === 0) return null;
      const key = `${i}/${k}`;
      if (memo.has(key)) return memo.get(key)!;
      let best: Split = null;
      for (let j = i + 1; j <= n; j++) {
        const item = parseItem(text(i, j));
        if (!item || (j < n && NESTED_GROUP.test(clean(text(i, j))))) continue; // a nested group runs to the end
        const rest = solve(j, k === undefined ? undefined : k - 1);
        if (!rest) continue;
        const unknown = unknowns(item) + rest.unknown;
        if (
          !best ||
          unknown < best.unknown ||
          (unknown === best.unknown &&
            rest.items.length + 1 > best.items.length)
        )
          best = {
            items: [item, ...rest.items],
            texts: [text(i, j), ...rest.texts],
            unknown,
          };
      }
      memo.set(key, best);
      return best;
    };
    const split = (count && solve(0, count)) || solve(0);
    if (!split) return null;
    let last: string | undefined; // the subject a following bound with none of its own takes
    return split.items.map((c, i) => {
      const own = bounded(clean(split.texts[i]));
      const m = own.subject && ELIDED.exec(own.subject);
      if (m && last && 'fact' in c && c.fact === UNKNOWN) {
        const window = /\bin the \d+ minutes\b/;
        if (!m[1] || window.test(last)) {
          const subject = m[1]
            ? last.replace(window, `in the ${m[1]} minutes`)
            : last;
          const fact = resolve(subject);
          if (fact && fact !== UNKNOWN) {
            last = subject;
            return { ...c, fact };
          }
        }
      }
      last = 'fact' in c && c.fact !== UNKNOWN ? own.subject : undefined;
      return c;
    });
  }

  function parseItem(raw: string): Condition | null {
    const t = clean(raw);
    if (!items.has(t)) {
      items.set(t, null);
      let m: RegExpExecArray | null;
      let c: Condition | null = null;
      const group = parseGroup(t);
      if (group !== undefined) c = group;
      else if ((m = /^it(?: is|'s) not the case that (.+)$/.exec(t))) {
        const inner = parseCond(m[1]);
        c = inner && { not: inner };
      } else if ((m = /^both (.+)$/.exec(t))) c = twoParts(m[1], 'all');
      else if ((m = /^either (.+)$/.exec(t))) c = twoParts(m[1], 'any');
      else c = leaf(t);
      items.set(t, c);
    }
    return items.get(t)!;
  }

  /** "both A and B" / "either A or B": the first split where both halves read. */
  function twoParts(t: string, kind: 'all' | 'any'): Condition | null {
    const ps = pieces(t, kind === 'all' ? /,?\s+and\s+/g : /,?\s+or\s+/g);
    for (let c = 1; c < ps.length; c++) {
      const a = parseCond(t.slice(0, ps[c - 1][1]));
      const b = a && parseCond(t.slice(ps[c][0]));
      if (a && b) return kind === 'all' ? { all: [a, b] } : { any: [a, b] };
    }
    return null;
  }

  /** A leaf with a resolved subject, or null when the subject text is not a subject (a list value, a remark). */
  function make(
    subject: string,
    op: Op,
    value: Value | Value[],
  ): Condition | null {
    const fact = resolve(subject);
    return fact === null ? null : { fact, op, value };
  }

  function leaf(t: string): Condition | null {
    if (STRUCTURE.test(t)) return null;
    // "…, not counting this transfer" / "…, this payment included" belongs to the count before it
    if (
      /^(?:(?:not )?counting|(?:not )?including|excluding) this\b|^this \w+ (?:is )?included$/.test(
        t,
      )
    )
      return null;
    for (const [re, fact] of STATEMENTS)
      if (re.test(t)) return { fact, op: 'eq', value: true };
    let m: RegExpExecArray | null;
    if ((m = /^(.+?) (?:is )?(one|none) of an empty list\b/.exec(t)))
      return make(m[1], m[2] === 'one' ? 'in' : 'not_in', []);
    if ((m = /^(.+?) contains? any of an empty list\b/.exec(t)))
      return make(m[1], 'contains_any', []);
    if (
      (m =
        /^(.+?) (?:is )?(one|none) of(?: these| the following)?(?: values)?:? (.+)$/.exec(
          t,
        ))
    ) {
      const values = list(m[3], resolve(m[1]) ?? UNKNOWN);
      return values && make(m[1], m[2] === 'one' ? 'in' : 'not_in', values);
    }
    if (
      (m =
        /^(.+?) contains? any of(?: these| the following)?(?:,? ignoring case)?:? (.+)$/.exec(
          t,
        ))
    ) {
      const values = list(m[2], UNKNOWN);
      return values && make(m[1], 'contains_any', values);
    }
    if ((m = /^(.+?) (?:is|are|was) missing_or_null$/.exec(t)))
      return make(m[1], 'is_missing', null);

    const b = bounded(t);
    if (b.count > 1) return null;
    if (b.subject)
      return (
        make(b.subject, b.op, b.value) ??
        (ELIDED.test(b.subject)
          ? { fact: UNKNOWN, op: b.op, value: b.value }
          : null) // "and no more than 4": the subject comes from the bound before
      );
    return equality(b.s);
  }

  /** A leaf's subject with its one bound cut out as `#`, the operator and the number. */
  function bounded(t: string) {
    // An amount filter on the counted events ("of 100 Taka or less each") belongs to the subject.
    const s = t.replace(
      /\bof (?:(at least|no more than|more than|less than) (-?\d+)|(-?\d+)(?: taka)? ([⊕⊖]))(?: taka)? each\b/,
      (_, w?: string, a?: string, b?: string, sym?: string) =>
        `each:${BOUND_OPS[w ?? sym!]}:${a ?? b}`,
    );
    const bounds = [...s.matchAll(BOUND)];
    if (bounds.length !== 1) return { s, count: bounds.length } as const;
    const b = bounds[0];
    return {
      s,
      count: 1,
      subject:
        s.slice(0, b.index) +
        '#' +
        (b[4] ?? '') +
        s.slice(b.index + b[0].length),
      op: BOUND_OPS[b[1] ?? b[5]],
      value: Number(b[2] ?? b[3]),
    } as const;
  }

  /** "<subject> is / equals / is not equal to / is something other than <value>", or "<statement> <value>". */
  function equality(t: string): Condition | null {
    let m: RegExpExecArray | null;
    let value: Value | undefined;
    let enums: { fact: string; code: string }[] = [];
    let at = -1;
    let units = '';
    if ((m = /(?:^|\s)(?:the string )?⟦(\d+)⟧$/.exec(t)))
      value = quotes[Number(m[1])];
    else if ((m = /(?:^|\s)the number (-?\d+)$/.exec(t))) value = Number(m[1]);
    else if ((m = /(?:^|\s)(true|false|null)$/.exec(t)))
      value = m[1] === 'null' ? null : m[1] === 'true';
    if (m) at = m.index;
    else {
      for (const e of ENUM_PHRASES) {
        const hit = new RegExp(`(?:^|\\s)(?:an? )?${escape(e.phrase)}$`).exec(
          t,
        );
        if (hit && (at < 0 || hit.index === at)) {
          at = hit.index;
          enums.push(e);
        }
      }
      if (at < 0 && (m = new RegExp(`(?:^|\\s)(-?\\d+)${UNITS}$`).exec(t))) {
        value = Number(m[1]);
        units = m[2];
        at = m.index;
      }
    }
    if (at < 0) {
      const fact = resolve(t);
      return fact && BOOLEANS.includes(fact)
        ? { fact, op: 'eq', value: true }
        : null;
    }
    let rest = t.slice(0, at).trim();
    if (!rest) return null;
    let op: Op = 'eq';
    const c =
      /\s+(is not equal to|is something other than|is equal to|equals|is|was|are)$/.exec(
        rest,
      );
    if (c) {
      if (/not equal|other than/.test(c[1])) op = 'neq';
      rest = rest.slice(0, c.index);
    }
    let fact = resolve(rest + units);
    if (!fact) return null;
    if (enums.length) {
      // "the customer is a student": the value names the field when the subject is only its owner.
      const own = enums.find((e) => e.fact === fact);
      const generic =
        /^(?:it|it's|this(?: \w+)?|the (?:customer|card|payment|event|transfer))$/.test(
          rest,
        );
      const pick =
        own ??
        (enums.length === 1 && (generic || fact === UNKNOWN)
          ? enums[0]
          : undefined);
      if (!pick) return null;
      if (own || generic) fact = pick.fact;
      value = pick.code;
    }
    return { fact, op, value: value ?? null };
  }

  function list(t: string, fact: string): Value[] | null {
    const out: Value[] = [];
    for (const raw of t.split(
      /\s*[,;/]\s*(?:(?:or|and)\s+)?|\s+(?:or|and)\s+/,
    )) {
      const item = raw.trim().replace(/\.$/, '');
      let m: RegExpExecArray | null;
      if ((m = /^(?:the string )?⟦(\d+)⟧$/.exec(item)))
        out.push(quotes[Number(m[1])]);
      else if (
        (m =
          /^(?:the number )?(-?\d+)(?: (?:taka|minutes?|days?|hours?))?$/.exec(
            item,
          ))
      )
        out.push(Number(m[1]));
      else if (item === 'true' || item === 'false') out.push(item === 'true');
      else if (item === 'null') out.push(null);
      else {
        const code = ENUMS[fact]?.[item.replace(/^(?:an?|the) /, '')];
        if (code === undefined) return null;
        out.push(code);
      }
    }
    return out;
  }

  const when = condition === undefined ? null : parseCond(condition);
  if (!when) return null;
  return {
    when,
    then: {
      decision: DECISIONS[(verb[1] ?? verb[2] ?? verb[3] ?? verb[4])[0]],
      reason: reason[1] ? REASONS[reason[1]] : 'NONE',
      freeze: FREEZE.test(s),
    },
    stop: STOP.test(s),
  };
}

/** Separator positions outside parentheses. */
function pieces(t: string, sep: RegExp): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  for (const m of t.matchAll(sep)) {
    const before = t.slice(0, m.index);
    if (before.split('(').length !== before.split(')').length) continue;
    out.push([start, m.index]);
    start = m.index + m[0].length;
  }
  out.push([start, t.length]);
  return out;
}

function unknowns(c: Condition): number {
  if ('fact' in c) return c.fact === UNKNOWN ? 1 : 0;
  if ('not' in c) return unknowns(c.not);
  return ('all' in c ? c.all : c.any).reduce((sum, x) => sum + unknowns(x), 0);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Subject phrase -> keyword of the table, or UNKNOWN (RL §1.6 item 5). Null when the text cannot be a subject:
 * empty, a quoted value, a trailing remark ("which is never true"), or two conditions run together.
 */
function resolve(raw: string): string | null {
  const s = raw
    .replace(/#/g, ' ')
    .replace(/\btaka\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:\s+(?:is|was|are|were|equals|has|have|had))+$/, '');
  const outside = s.replace(/\([^)]*\)/g, '');
  if (
    !/[a-z]{2}/.test(outside) ||
    /⟦|;|\b(?:and|ignoring case)\b|(?:^|,\s*)which\b/.test(outside)
  )
    return null;
  for (const [re, keyword] of SPECIFIC) if (re.test(s)) return keyword;
  if (FEATURE_CUE.test(s)) return feature(s) ?? UNKNOWN;
  if (/\b(?:risk|score|rating|trust)\b/.test(s)) return UNKNOWN;
  for (const [re, keyword] of FIELDS) if (re.test(s)) return keyword;
  return UNKNOWN;
}

/** Reads what a feature phrase counts, keys, windows and aggregates, and finds the one table row that fits. */
function feature(phrase: string): string | undefined {
  let s = phrase;
  let window: number | undefined;
  s = s.replace(
    /\b(?:in|during) the (?:last )?(\d+) minutes\b/,
    (_, n: string) => {
      window = Number(n);
      return ' ';
    },
  );
  const inc =
    /\b(?:not counting|excluding|not including) this\b|\bdoes not count\b/.test(
      s,
    )
      ? false
      : /\b(?:counting|including) this\b|\bthis (?:\w+ ){0,2}(?:is )?included\b|\bthis (?:one|event|payment|transfer) too\b/.test(
            s,
          )
        ? true
        : undefined;

  let agg: Agg | undefined;
  const distinct =
    /\b(?:(?:number of|how many) )?different (sending accounts?|accounts?|senders?|payers?|customers?|people|devices?|(?:mfs )?agents?)\b/.exec(
      s,
    );
  if (distinct) {
    const w = distinct[1];
    agg = `distinct:${/agent/.test(w) ? 'agent_id' : /device/.test(w) ? 'device_id' : /customer|people/.test(w) ? 'customer.id' : 'account_id'}`;
    s = s.replace(distinct[0], ' ');
  }

  let filter: Filter | undefined;
  const each = /\beach:(gte|lte|gt|lt):(-?\d+)/.exec(s);
  if (each) {
    filter = `amount ${each[1]} ${each[2]}` as Filter;
    s = s.replace(each[0], ' ');
  }
  const newPayee =
    /\bto (?:new payees|payees? (?:(?:that|whom|who) )?(?:the customer|they|this customer)? ?(?:had|has|have) never (?:paid|sent to)(?: before)?)/;
  if (newPayee.test(s)) {
    filter = 'new_payee';
    s = s.replace(newPayee, ' ');
  } else if (/\bor not\b/.test(s)) filter = undefined;
  else if (/\b(?:failed|unsuccessful)\b/.test(s)) filter = 'failed';
  else if (/\b(?:successful(?:ly)?|worked|succeeded)\b/.test(s))
    filter = 'succeeded';

  const types = new Set<string>();
  if (/\boutgoing payments?\b/.test(s))
    ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'].forEach((t) =>
      types.add(t),
    );
  if (/\btransfers?\b/.test(s)) types.add('TRANSFER');
  if (/\bcash-?outs?\b/.test(s)) types.add('MFS_CASHOUT');
  if (/\bcard payments?\b/.test(s)) types.add('CARD_TXN');
  if (/\bbill payments?\b/.test(s)) types.add('BILL_PAY');
  if (/\blog ?ins?\b|\blogged in\b/.test(s)) types.add('LOGIN');
  if (/\bsim\b.*\bswap/.test(s)) types.add('SIM_SWAP');
  if (/\bdevice changes?\b|\bchanged (?:the |their )?device\b/.test(s))
    types.add('DEVICE_CHANGE');
  if (/\bpassword\b.*\breset|\breset (?:the |their )?password\b/.test(s))
    types.add('PASSWORD_RESET');

  const same = /\bsame (card|device|payee|customer|account)\b/.exec(s)?.[1];
  const key =
    same ??
    (/\b(?:the|this) card\b(?! payments?)/.test(s)
      ? 'card'
      : /\b(?:the|this) device\b(?! changes?)/.test(s)
        ? 'device'
        : /\bpayee\b/.test(s)
          ? 'payee'
          : /\baccount\b/.test(s)
            ? 'account'
            : /\b(?:customer|their|they)\b/.test(s)
              ? 'customer'
              : undefined);
  const keyField =
    key &&
    {
      card: 'card_id',
      device: 'device_id',
      payee: 'counterparty.account_id',
      customer: 'customer.id',
      account: 'account_id',
    }[key];

  agg ??= /\b(?:total|sum|adds? up)\b/.test(s)
    ? 'sum'
    : /\b(?:largest|biggest|highest|maximum)\b/.test(s)
      ? 'max'
      : /\bmemo\b/.test(s)
        ? 'latest:memo'
        : /\bmethod\b|\bdone (?:by|through|via)\b/.test(s)
          ? 'latest:method'
          : /\bnew device\b/.test(s)
            ? 'latest:new_device_id'
            : /\b(?:ago|since)\b/.test(s)
              ? 'mins_since'
              : 'count';

  const fits = Object.entries(FEATURES).filter(
    ([, f]) =>
      f.agg === agg &&
      f.window === window &&
      f.filter === filter &&
      (keyField === undefined || f.key === keyField) &&
      (inc === undefined || !!f.inc === inc) &&
      f.types.length === types.size &&
      f.types.every((t) => types.has(t)),
  );
  // Unsaid inclusion reads as "before this one" when the table has both (f.out_sum_30m vs f.out_sum_30m_inc).
  const pick = fits.length > 1 ? fits.filter(([, f]) => !f.inc) : fits;
  return pick.length === 1 ? pick[0][0] : undefined;
}
