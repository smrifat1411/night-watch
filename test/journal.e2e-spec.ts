import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/setup.js';

const customer = {
  id: 'C-1',
  segment: 'GENERAL',
  age_band: '36-45',
  account_age_days: 10,
  last_active_days: 1,
  avg_monthly_out: 5000,
  home_geo: 'Khulna',
};
const at = (seq: number) => `2026-12-10T23:${String(seq).padStart(2, '0')}:00+06:00`;
const event = (seq: number, type: string, fields: object = {}) => ({
  session_id: 'S-restart',
  seq,
  type,
  ts: at(seq),
  received_at: at(seq),
  ...fields,
});
const cashout = (seq: number, amount: number) =>
  event(seq, 'MFS_CASHOUT', { customer, account_id: 'A-1', amount, agent_id: 'AG-1', geo: 'Khulna' });
const night = [
  event(1, 'SESSION_START', {
    config: {
      night_start: at(0),
      night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: 1,
      gap_timeout_ms: 100,
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10_000 }],
      rules: { version: 'v1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
    },
  }),
  cashout(2, 3000),
  cashout(4, 3000), // seq 3 never comes: given up, and the give-up is journaled
  cashout(5, 3000),
  cashout(6, 3000),
  event(7, 'SESSION_END'),
];

async function start() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app);
  await app.init();
  return app;
}

async function play(app: NestExpressApplication, events: object[]) {
  const replies: [number, unknown][] = [];
  for (const e of events) {
    const res = await request(app.getHttpServer()).post('/decide').send(e);
    replies.push([res.status, res.body]);
  }
  return replies;
}

describe('journal: a restarted process continues every open night', () => {
  const dir = mkdtempSync(join(tmpdir(), 'night-watch-'));
  afterAll(() => {
    delete process.env.JOURNAL_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers the second half of a night identically after a restart', async () => {
    const straight = await start();
    const expected = await play(straight, night);
    await straight.close();

    process.env.JOURNAL_DIR = dir;
    const before = await start();
    const firstHalf = await play(before, [...night.slice(0, 4), cashout(3, 3000)]);
    await before.close();

    const after = await start();
    const secondHalf = await play(after, [cashout(2, 3000), cashout(3, 3000), ...night.slice(4)]);
    await after.close();

    expect(firstHalf.slice(0, 4)).toEqual(expected.slice(0, 4));
    expect(firstHalf[4]).toEqual([409, { error: 'STALE_SEQ' }]);
    expect(secondHalf[0]).toEqual(expected[1]); // a duplicate after the restart replays the stored answer
    expect(secondHalf[1]).toEqual([409, { error: 'STALE_SEQ' }]); // the give-up was journaled too
    expect(secondHalf.slice(2)).toEqual(expected.slice(4));
  });
});

describe('journal: a far-future seq', () => {
  const dir = mkdtempSync(join(tmpdir(), 'night-watch-'));
  afterAll(() => {
    delete process.env.JOURNAL_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  it('is given up without stalling, and the restarted process still boots', async () => {
    const far = 9_000_000_000_000;
    const farCashout = (seq: number) => ({ ...cashout(seq, 100), ts: at(5), received_at: at(5) });
    process.env.JOURNAL_DIR = dir;
    const before = await start();
    const started = Date.now();
    const [, first] = await play(before, [night[0], farCashout(far)]);
    expect(first[0]).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
    await before.close();

    const after = await start();
    const replies = await play(after, [cashout(2, 100), farCashout(far + 1)]);
    await after.close();
    expect(replies[0]).toEqual([409, { error: 'STALE_SEQ' }]);
    expect(replies[1][0]).toBe(200);
  });
});
