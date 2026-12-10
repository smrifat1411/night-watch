import { z } from 'zod';

// PS §7.2: "YYYY-MM-DDTHH:MM:SS+06:00: whole seconds, Bangladesh time".
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+06:00$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isCalendarDate(match: RegExpExecArray | null): boolean {
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const timestamp = z.string().refine((s) => isCalendarDate(TIMESTAMP.exec(s)));
const date = z.string().refine((s) => isCalendarDate(DATE.exec(s)));
const count = z.int().min(0);
const amount = z.int().min(1);

const customer = z.object({
  id: z.string(),
  segment: z.enum(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']),
  age_band: z.enum(['18-25', '26-35', '36-45', '46-59', '60+']),
  account_age_days: count,
  last_active_days: count,
  avg_monthly_out: count,
  home_geo: z.string(),
});

// RL §1.1: the ruleset's contents are never validated here; compiling decides (422).
const ruleset = z.looseObject({});

const envelope = z.object({
  session_id: z.string(),
  seq: z.int().min(1),
  type: z.string(),
  ts: timestamp,
  received_at: timestamp,
});

const money = { customer, account_id: z.string(), amount };
const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  envelope.extend({ ...shape, type: z.literal(type) });

export const schemas = {
  SESSION_START: event('SESSION_START', {
    config: z.object({
      night_start: timestamp,
      night_end: timestamp,
      hold_capacity_per_hour: count,
      gap_timeout_ms: count,
      accounts: z.array(z.object({ account_id: z.string(), customer_id: z.string(), balance: z.int() })),
      rules: ruleset,
    }),
  }).refine((e) => e.seq === 1), // PS §6 "seq = 1 is always SESSION_START"
  RULES_UPDATE: event('RULES_UPDATE', { rules: ruleset }),
  SESSION_END: event('SESSION_END', {}),
  ANALYST_VERDICT: event('ANALYST_VERDICT', { ref_seq: z.int().min(1), verdict: z.enum(['FRAUD', 'LEGIT']) }),
  LOGIN: event('LOGIN', { customer, device_id: z.string(), geo: z.string(), success: z.boolean() }),
  SIM_SWAP: event('SIM_SWAP', { customer }),
  DEVICE_CHANGE: event('DEVICE_CHANGE', { customer, old_device_id: z.string(), new_device_id: z.string() }),
  PASSWORD_RESET: event('PASSWORD_RESET', { customer, device_id: z.string(), method: z.string() }),
  BENEFICIARY_ADD: event('BENEFICIARY_ADD', {
    customer,
    beneficiary: z.object({ account_id: z.string(), bank: z.string(), name: z.string() }),
  }),
  SALARY_CREDIT: event('SALARY_CREDIT', { ...money, source: z.string() }),
  REMITTANCE_IN: event('REMITTANCE_IN', { ...money, source_country: z.string() }),
  BILL_PAY: event('BILL_PAY', { ...money, biller_category: z.string() }),
  CARD_TXN: event('CARD_TXN', {
    ...money,
    card_id: z.string(),
    merchant: z.object({ id: z.string(), category: z.string(), country: z.string() }),
    entry_mode: z.enum(['ONLINE', 'POS']),
  }),
  MFS_CASHOUT: event('MFS_CASHOUT', { ...money, agent_id: z.string(), geo: z.string(), memo: z.string().nullish() }),
  TRANSFER: event('TRANSFER', {
    ...money,
    rail: z.enum(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']),
    device_id: z.string(),
    geo: z.string(),
    counterparty: z.object({
      account_id: z.string(),
      bank: z.string(),
      name: z.string(),
      first_seen: date.nullable(), // "The key itself is required."
    }),
    memo: z.string().nullish(),
  }),
};

export type EventType = keyof typeof schemas;
export type NightEvent = z.infer<(typeof schemas)[EventType]>;
export type EventOf<T extends EventType> = z.infer<(typeof schemas)[T]>;

export const MONEY_IN: ReadonlySet<string> = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);

export type ValidationError = 'MALFORMED_JSON' | 'MISSING_FIELD' | 'INVALID_FIELD' | 'UNKNOWN_TYPE';

/** PS §8.4, checked in the order that keeps one defect from showing up as another code. */
export function parseEvent(raw: unknown): { event: NightEvent } | { error: ValidationError } {
  let body: unknown;
  try {
    body = typeof raw === 'string' ? JSON.parse(raw) : undefined;
  } catch {
    return { error: 'MALFORMED_JSON' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'MALFORMED_JSON' };

  const head = envelope.safeParse(body, { reportInput: true });
  if (!head.success) return { error: codeOf(head.error) };
  // PS §7.2 received_at is "Never earlier than ts"; one format and offset, so text order is time order.
  if (head.data.received_at < head.data.ts) return { error: 'INVALID_FIELD' };
  if (!Object.hasOwn(schemas, head.data.type)) return { error: 'UNKNOWN_TYPE' };

  const full = schemas[head.data.type as EventType].safeParse(body, { reportInput: true });
  if (!full.success) return { error: codeOf(full.error) };
  const event: NightEvent = full.data;
  // PS §7.4 "On INTERNAL, counterparty.account_id is another A- account of the night."
  if (event.type === 'TRANSFER' && event.rail === 'INTERNAL' && event.counterparty.account_id === event.account_id) {
    return { error: 'INVALID_FIELD' };
  }
  return { event };
}

// "A required field is absent, or present with the value null" is MISSING_FIELD; every other failure is INVALID_FIELD.
function codeOf(error: z.ZodError): ValidationError {
  const issue = error.issues[0];
  return issue?.input == null ? 'MISSING_FIELD' : 'INVALID_FIELD'; // enums report a missing value as invalid_value, so test the input
}
