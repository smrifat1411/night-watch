import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Bank, type Reply } from '../bank/bank.js';
import type { EventOf, NightEvent } from '../decide/event.schema.js';
import { Journal, type Entry } from './journal.js';

const EVICT_AFTER_END_MS = 6 * 60 * 60_000; // late duplicates of a finished night still get their stored answer

interface Waiting {
  event: NightEvent;
  key: string;
  arrivedAt: number;
  answer: Promise<Reply>;
  resolve: (reply: Reply) => void;
}

class Night {
  head = 1; // next seq to process
  readonly answered = new Map<number, { key: string; reply: Reply }>();
  readonly waiting = new Map<number, Waiting>();
  gapTimer: NodeJS.Timeout | undefined;

  constructor(
    readonly id: string,
    readonly bank: Bank,
    readonly gapMs: number,
  ) {}
}

const error = (status: number, code: string): Reply => ({ status, body: { error: code } });

/**
 * Puts each night back in seq order (PS §6): processes the head, holds early seqs open until their turn,
 * gives up a gap after gap_timeout_ms, and answers duplicates with the stored response.
 *
 * Every event is processed synchronously, so the event loop is the per-night lock: nothing can run between
 * a balance check and its debit. Nights never wait on each other.
 */
@Injectable()
export class NightService implements OnModuleInit {
  private readonly logger = new Logger(NightService.name);
  private readonly nights = new Map<string, Night>();
  private readonly journal = new Journal(process.env.JOURNAL_DIR);

  onModuleInit() {
    for (const [id, entries] of this.journal.load()) {
      try {
        for (const entry of entries) {
          if ('event' in entry) this.process(this.nights.get(id) ?? this.open(entry.event), entry.event, false);
          else this.skipTo(this.nights.get(id)!, entry.giveUpTo, false);
        }
      } catch (err) {
        this.nights.delete(id); // one unreadable journal must not stop the service from booting
        this.logger.error({ message: 'journal replay failed', session: id, err });
      }
    }
    this.logger.log(`restored ${this.nights.size} nights`);
  }

  submit(event: NightEvent): Reply | Promise<Reply> {
    const night = this.nights.get(event.session_id);
    if (!night) {
      if (event.type !== 'SESSION_START') return error(400, 'UNKNOWN_SESSION');
      return this.process(this.open(event), event, true);
    }
    const rejected = this.checkAccounts(night.bank, event);
    if (rejected) return rejected;

    const key = payloadKey(event);
    const done = night.answered.get(event.seq);
    if (done) return done.key === key ? done.reply : error(409, 'PAYLOAD_MISMATCH');
    if (event.seq < night.head) return error(409, 'STALE_SEQ'); // below head and unanswered: given up
    const held = night.waiting.get(event.seq);
    if (held) return held.key === key ? held.answer : error(409, 'PAYLOAD_MISMATCH');

    if (event.seq === night.head) {
      const reply = this.process(night, event, true);
      this.drain(night);
      return reply;
    }
    const { promise: answer, resolve } = Promise.withResolvers<Reply>();
    night.waiting.set(event.seq, { event, key, arrivedAt: Date.now(), answer, resolve });
    this.armGapTimer(night);
    return answer;
  }

  private open(start: NightEvent): Night {
    const { config } = start as EventOf<'SESSION_START'>;
    const night = new Night(start.session_id, new Bank(config), config.gap_timeout_ms);
    this.nights.set(night.id, night);
    return night;
  }

  // PS §8.4 UNKNOWN_ACCOUNT: a money event's account, or the payee of an INTERNAL transfer, is not in config.accounts.
  // PS §7.4 account_id is "always the account of the event's customer": another customer's account is INVALID_FIELD (Q-29).
  private checkAccounts(bank: Bank, event: NightEvent): Reply | undefined {
    if (!('account_id' in event)) return undefined;
    const owner = bank.ownerOf(event.account_id);
    const internalPayee = event.type === 'TRANSFER' && event.rail === 'INTERNAL' ? event.counterparty.account_id : undefined;
    if (owner === undefined || (internalPayee && bank.ownerOf(internalPayee) === undefined)) return error(400, 'UNKNOWN_ACCOUNT');
    if (owner !== event.customer.id) return error(400, 'INVALID_FIELD');
    return undefined;
  }

  private process(night: Night, event: NightEvent, journal: boolean): Reply {
    if (journal) this.record(night.id, { event });
    let reply: Reply;
    try {
      reply = night.bank.process(event);
    } catch (err) {
      // A bug must cost one answer, not the night: the seq still takes its turn and later events go on.
      this.logger.error({ message: 'event failed', session: night.id, seq: event.seq, err });
      reply = error(500, 'INTERNAL_ERROR');
    }
    night.answered.set(event.seq, { key: payloadKey(event), reply });
    night.head = event.seq + 1;
    if (event.type === 'SESSION_END') this.evictLater(night.id);
    return reply;
  }

  /** Processes every waiting event whose turn has come, then re-arms the gap timer for what is left. */
  private drain(night: Night): void {
    for (let next = night.waiting.get(night.head); next; next = night.waiting.get(night.head)) {
      night.waiting.delete(next.event.seq);
      next.resolve(this.process(night, next.event, true));
    }
    this.armGapTimer(night);
  }

  // Q-12 reading A: a missing seq is given up gap_timeout_ms after the first later event arrived, and every
  // missing seq below the lowest waiting one goes together, so no held request waits more than one timeout.
  private armGapTimer(night: Night): void {
    clearTimeout(night.gapTimer);
    night.gapTimer = undefined;
    if (night.waiting.size === 0) return;
    const firstArrival = Math.min(...[...night.waiting.values()].map((w) => w.arrivedAt));
    night.gapTimer = setTimeout(() => {
      try {
        this.skipTo(night, Math.min(...night.waiting.keys()), true);
        this.drain(night);
      } catch (err) {
        this.logger.error({ message: 'gap give-up failed', session: night.id, err });
      }
    }, firstArrival + night.gapMs - Date.now());
  }

  private skipTo(night: Night, seq: number, journal: boolean): void {
    if (journal) this.record(night.id, { giveUpTo: seq });
    night.head = Math.max(night.head, seq);
  }

  private record(id: string, entry: Entry): void {
    try {
      this.journal.append(id, entry);
    } catch (err) {
      this.logger.error({ message: 'journal append failed', session: id, err }); // keep answering; durability degrades
    }
  }

  private evictLater(id: string): void {
    setTimeout(() => {
      this.nights.delete(id);
      try {
        this.journal.remove(id);
      } catch (err) {
        this.logger.error({ message: 'journal remove failed', session: id, err });
      }
    }, EVICT_AFTER_END_MS).unref();
  }
}

/**
 * Q-6 B: two deliveries are the same payload when every listed field matches; received_at and unlisted
 * fields (already stripped by the schema) do not count, nor does key order. An absent memo equals a null one.
 */
function payloadKey(event: NightEvent): string {
  const { received_at: _ignored, ...rest } = event;
  return JSON.stringify(rest, (_, value: unknown) =>
    value === null
      ? undefined
      : value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
        : value,
  );
}
