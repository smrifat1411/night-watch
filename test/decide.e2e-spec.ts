import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/setup.js';

const GAP_MS = 200;
const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
const customer = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  account_age_days: 0,
  last_active_days: 0,
  avg_monthly_out: 0,
  home_geo: 'Rajshahi',
};

let sessions = 0;
let app: NestExpressApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app);
  await app.init();
});

afterAll(() => app.close());

const post = (body: unknown, contentType = 'application/json') =>
  request(app.getHttpServer())
    .post('/decide')
    .set('Content-Type', contentType)
    .send(typeof body === 'string' ? body : JSON.stringify(body));

const at = (seq: number) => `2026-12-10T23:${String(seq).padStart(2, '0')}:00+06:00`;

/** Starts a fresh night (one account A-1) and returns a builder for its events. */
async function night(balance = 50_000, rules: object = { version: 'v1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] }) {
  const session_id = `S-${++sessions}`;
  const event = (seq: number, type: string, fields: object = {}) => ({
    session_id,
    seq,
    type,
    ts: at(seq),
    received_at: at(seq),
    ...fields,
  });
  const config = {
    night_start: at(0),
    night_end: '2026-12-11T04:00:00+06:00',
    hold_capacity_per_hour: 0,
    gap_timeout_ms: GAP_MS,
    accounts: [
      { account_id: 'A-1', customer_id: 'C-1', balance },
      { account_id: 'A-2', customer_id: 'C-2', balance: 0 },
    ],
    rules,
  };
  await post(event(1, 'SESSION_START', { config })).expect(200, ACK);
  const login = (seq: number, extra: object = {}) =>
    event(seq, 'LOGIN', { customer, device_id: 'D-1', geo: 'Dhaka', success: false, ...extra });
  const cashout = (seq: number, amount: number) =>
    event(seq, 'MFS_CASHOUT', { customer, account_id: 'A-1', amount, agent_id: 'AG-1', geo: 'Dhaka' });
  const transfer = (seq: number, extra: object = {}) =>
    event(seq, 'TRANSFER', {
      customer,
      account_id: 'A-1',
      amount: 1000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-9', bank: 'Eastern Bank', name: 'Payee', first_seen: null },
      ...extra,
    });
  return { session_id, event, login, cashout, transfer };
}

describe('POST /decide: body and validation (PS §8.4)', () => {
  it.each(['{bad', '[]', '"x"', '42', 'null', ''])('%j -> 400 MALFORMED_JSON', async (raw) => {
    await post(raw).expect(400, { error: 'MALFORMED_JSON' });
  });

  it('parses JSON whatever the Content-Type', async () => {
    const n = await night();
    await post(JSON.stringify(n.login(2)), 'text/plain').expect(200, ACK);
  });

  it('accepts false, 0 and "" as present values (trap 7)', async () => {
    const n = await night(0);
    await post(n.login(2, { success: false })).expect(200, ACK);
    await post(n.transfer(3, { amount: 1, memo: '' })).expect(200);
  });

  it.each([
    ['type absent', { type: undefined }, 'MISSING_FIELD'],
    ['device_id null', { device_id: null }, 'MISSING_FIELD'],
    ['customer.home_geo absent', { customer: { ...customer, home_geo: undefined } }, 'MISSING_FIELD'],
    ['success as a string', { success: 'false' }, 'INVALID_FIELD'],
    ['seq 0', { seq: 0 }, 'INVALID_FIELD'],
    ['ts in UTC', { ts: '2026-12-10T17:02:00Z' }, 'INVALID_FIELD'],
    ['impossible date', { ts: '2026-02-30T10:00:00+06:00', received_at: '2026-02-30T10:00:00+06:00' }, 'INVALID_FIELD'],
    ['received_at before ts', { received_at: '2026-12-10T23:01:59+06:00' }, 'INVALID_FIELD'],
    ['segment not in the enum', { customer: { ...customer, segment: 'RETIRED' } }, 'INVALID_FIELD'],
    ['unknown type', { type: 'REFUND' }, 'UNKNOWN_TYPE'],
  ])('LOGIN with %s -> 400 %s', async (_, change, code) => {
    const n = await night();
    await post({ ...n.login(2), ...change }).expect(400, { error: code });
  });

  it.each([
    ['amount null', { amount: null }, 'MISSING_FIELD'],
    ['amount 0', { amount: 0 }, 'INVALID_FIELD'],
    ['amount 150.5', { amount: 150.5 }, 'INVALID_FIELD'],
    ['rail in lower case', { rail: 'npsb' }, 'INVALID_FIELD'],
    ['rail absent', { rail: undefined }, 'MISSING_FIELD'],
    ['customer.segment null', { customer: { ...customer, segment: null } }, 'MISSING_FIELD'],
    ["another customer's account", { account_id: 'A-2' }, 'INVALID_FIELD'],
    ['first_seen key absent', { counterparty: { account_id: 'X-9', bank: 'B', name: 'N' } }, 'MISSING_FIELD'],
    ['first_seen not a date', { counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: '02-11-2026' } }, 'INVALID_FIELD'],
    ['an account not in config', { account_id: 'A-404' }, 'UNKNOWN_ACCOUNT'],
    ['an INTERNAL payee not in config', { rail: 'INTERNAL' }, 'UNKNOWN_ACCOUNT'],
    ['an INTERNAL payment to itself', { rail: 'INTERNAL', counterparty: { account_id: 'A-1', bank: 'B', name: 'N', first_seen: null } }, 'INVALID_FIELD'],
  ])('TRANSFER with %s -> 400 %s', async (_, change, code) => {
    const n = await night();
    await post({ ...n.transfer(2), ...change }).expect(400, { error: code });
  });

  it('answers UNKNOWN_SESSION before any SESSION_START, and ignores unlisted fields', async () => {
    const n = await night();
    await post({ ...n.login(2), session_id: 'S-never' }).expect(400, { error: 'UNKNOWN_SESSION' });
    await post({ ...n.login(2), channel: 'APP', customer: { ...customer, vip: true } }).expect(200, ACK);
  });
});

describe('POST /decide: order, gaps and duplicates (PS §6)', () => {
  it('holds an early seq until the missing one arrives (no STALE_SEQ for a late wave member)', async () => {
    const n = await night();
    const [three, two] = await Promise.all([post(n.login(3)), post(n.login(2))]);
    expect([three.status, two.status]).toEqual([200, 200]);
  });

  it('gives up a gap after gap_timeout_ms on its own timer, then answers STALE_SEQ for the late copy', async () => {
    const n = await night();
    const started = Date.now();
    await post(n.login(3)).expect(200, ACK);
    expect(Date.now() - started).toBeGreaterThanOrEqual(GAP_MS - 5);
    await post(n.login(2)).expect(409, { error: 'STALE_SEQ' });
    await post(n.login(4)).expect(200, ACK);
  });

  it('gives up consecutive missing seqs together', async () => {
    const n = await night();
    const started = Date.now();
    await post(n.login(5)).expect(200, ACK);
    expect(Date.now() - started).toBeLessThan(2 * GAP_MS);
  });

  it('lets a valid seq follow a 400 for the same seq (a 400 takes no turn)', async () => {
    const n = await night();
    await post(n.cashout(2, -5)).expect(400, { error: 'INVALID_FIELD' });
    await post(n.cashout(2, 5)).expect(200);
  });

  it('replays the stored answer for a duplicate and rejects a different payload', async () => {
    const n = await night();
    const first = await post(n.cashout(2, 1000)).expect(200);
    await post(n.cashout(3, 1000)).expect(200);
    await post({ ...n.cashout(2, 1000), received_at: at(9), attempt: 2 }).expect(200, first.body);
    await post(n.cashout(2, 1001)).expect(409, { error: 'PAYLOAD_MISMATCH' });
    await post(n.event(1, 'SESSION_END')).expect(409, { error: 'PAYLOAD_MISMATCH' });
  });

  it('answers both copies of a held seq with the same response, processed once', async () => {
    const n = await night();
    const copies = Promise.all([post(n.cashout(3, 1000)), post(n.cashout(3, 1000))]);
    await post(n.cashout(2, 1000)).expect(200);
    const [a, b] = await copies;
    expect(a.body).toEqual(b.body);
    expect(a.body.balance_after).toBe(48_000);
  });

  it('keeps a finished night for late duplicates', async () => {
    const n = await night();
    await post(n.event(2, 'SESSION_END')).expect(200, ACK);
    await post(n.event(2, 'SESSION_END')).expect(200, ACK);
  });
});

describe('POST /decide: money (PS §10)', () => {
  it('credits money coming in', async () => {
    const n = await night(100);
    await post(n.event(2, 'SALARY_CREDIT', { customer, account_id: 'A-1', amount: 900, source: 'ACME' })).expect(200, {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: 1000,
      explanation: 'APPROVE: NONE (no rule matched).',
    });
  });

  it('decides a rush by seq order, not arrival (trap 14)', async () => {
    const n = await night(50_000);
    const seqs = Array.from({ length: 30 }, (_, i) => i + 2).sort(() => Math.random() - 0.5);
    const replies = await Promise.all(seqs.map((seq) => post(n.cashout(seq, 5000))));
    const bySeq = new Map(replies.map((r, i) => [seqs[i], r.body]));
    for (let seq = 2; seq <= 31; seq++) {
      const won = seq <= 11;
      expect(bySeq.get(seq)).toMatchObject({
        decision: won ? 'APPROVE' : 'DECLINE',
        reason_codes: [won ? 'NONE' : 'INSUFFICIENT_FUNDS'],
        balance_after: won ? 50_000 - 5000 * (seq - 1) : 0,
      });
    }
  });

  it('credits the receiver of an approved INTERNAL transfer', async () => {
    const n = await night(5000);
    const internal = { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'Two', first_seen: null } };
    await post(n.transfer(2, internal)).expect(200);
    const back = { customer: { ...customer, id: 'C-2' }, account_id: 'A-2', amount: 1000, agent_id: 'AG-1', geo: 'Dhaka' };
    await post(n.event(3, 'MFS_CASHOUT', back)).expect(200).expect((r) => expect(r.body.balance_after).toBe(0));
  });
});
