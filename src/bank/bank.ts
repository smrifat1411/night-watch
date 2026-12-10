import { Logger } from '@nestjs/common';
import { MONEY_IN, type EventOf, type NightEvent } from '../decide/event.schema.js';
import { compile, evaluate, factsFor, type CompiledRuleset, type Ruleset } from '../rules/index.js';

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

type Config = EventOf<'SESSION_START'>['config'];
type MoneyEvent = Extract<NightEvent, { amount: number }>;
type Decision = 'APPROVE' | 'HOLD' | 'DECLINE';

const logger = new Logger('Bank');

interface Hold {
  account: string;
  amount: number;
  creditTo?: string; // receiving A- account of an INTERNAL transfer
}

// PS §8.2: "For every non-money event, the correct response is" exactly this.
const ACK: Reply = { status: 200, body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } };

/** One night's bank: balances, holds, freezes, capacity, confirmed-fraud payees and the live rules (PS §10). */
export class Bank {
  private readonly balances: Map<string, number>;
  private readonly owners: Map<string, string>;
  private readonly frozen = new Set<string>();
  private readonly openHolds = new Map<number, Hold>();
  private readonly holdsPerHour = new Map<string, number>();
  private readonly history: NightEvent[] = []; // RL §1.6: every processed event, in seq order, whatever its decision
  private ruleset: CompiledRuleset = { version: '', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [], skipped: [] };

  constructor(private readonly config: Config) {
    this.balances = new Map(config.accounts.map((a) => [a.account_id, a.balance]));
    this.owners = new Map(config.accounts.map((a) => [a.account_id, a.customer_id]));
  }

  /** The customer_id that owns an account of this night, or undefined if config.accounts does not list it. */
  ownerOf(accountId: string): string | undefined {
    return this.owners.get(accountId);
  }

  /** Applies one valid, new event of this night, in seq order, and returns its response. */
  process(event: NightEvent): Reply {
    const reply = this.apply(event);
    this.history.push(event);
    return reply;
  }

  private apply(event: NightEvent): Reply {
    switch (event.type) {
      case 'SESSION_START':
      case 'RULES_UPDATE':
        return this.load(event.type === 'SESSION_START' ? event.config.rules : event.rules, event.type);
      case 'ANALYST_VERDICT':
        this.verdict(event);
        return ACK;
      case 'SALARY_CREDIT':
      case 'REMITTANCE_IN':
      case 'TRANSFER':
      case 'CARD_TXN':
      case 'BILL_PAY':
      case 'MFS_CASHOUT':
        return { status: 200, body: this.money(event) };
      default:
        return ACK;
    }
  }

  /** RL §1.8. A rule whose text cannot be read is skipped rather than failing the whole ruleset: the expected answer is always the ACK. */
  private load(ruleset: Record<string, unknown>, type: 'SESSION_START' | 'RULES_UPDATE'): Reply {
    try {
      this.ruleset = compile(ruleset as unknown as Ruleset);
    } catch (err) {
      // A failed SESSION_START leaves the night with "no rules": every event gets the ruleset's default.
      // A failed RULES_UPDATE keeps the previous ruleset.
      if (type === 'SESSION_START' && ruleset.default) this.ruleset.default = ruleset.default as Ruleset['default'];
      logger.warn({ message: 'ruleset not compiled', type, err });
      return { status: 422, body: { error: 'COMPILATION_FAILED' } };
    }
    if (this.ruleset.skipped.length) logger.warn({ message: 'rule texts not read', version: this.ruleset.version, ids: this.ruleset.skipped });
    return ACK;
  }

  /** PS §10.4 */
  private verdict(event: EventOf<'ANALYST_VERDICT'>): void {
    const hold = this.openHolds.get(event.ref_seq);
    if (hold) {
      this.openHolds.delete(event.ref_seq);
      if (event.verdict === 'FRAUD') this.credit(hold.account, hold.amount); // released
      else if (hold.creditTo) this.credit(hold.creditTo, hold.amount); // captured: the reserve already left the sender
    }
    // A FRAUD verdict's confirmed-fraud payee is read from the history by the rule engine (counterparty.confirmed_fraud).
  }

  /** PS §10.2 steps 1–7. */
  private money(event: MoneyEvent): Record<string, unknown> {
    const account = event.account_id;
    const answer = (decision: Decision, reasons: string[], extra: Record<string, unknown> = {}) => ({
      decision,
      reason_codes: reasons,
      matched_rules: [],
      actions: [],
      ...extra,
      balance_after: this.balances.get(account),
      explanation: explain(decision, reasons, (extra.matched_rules as string[] | undefined) ?? []),
    });

    if (MONEY_IN.has(event.type)) {
      this.credit(account, event.amount);
      return answer('APPROVE', ['NONE']);
    }
    if (this.frozen.has(account)) return answer('DECLINE', ['ACCOUNT_FROZEN']);
    if (this.balances.get(account)! < event.amount) return answer('DECLINE', ['INSUFFICIENT_FUNDS']);

    const facts = factsFor(this.ruleset, event, { events: this.history, balance: this.balances.get(account)! });
    const rules = evaluate(this.ruleset, event, facts);
    let decision = rules.decision;
    let reasons: string[] = rules.reasons;
    const hour = event.ts.slice(0, 13); // ts is Dhaka time (+06:00), so YYYY-MM-DDTHH is the Dhaka hour
    const held = this.holdsPerHour.get(hour) ?? 0;
    if (decision === 'HOLD' && held >= this.config.hold_capacity_per_hour) {
      decision = 'APPROVE';
      reasons = ['HOLD_CAPACITY_EXCEEDED'];
    }
    const actions = decision === 'DECLINE' && rules.freeze ? [{ type: 'FREEZE', account_id: account }] : [];
    if (actions.length) this.frozen.add(account);

    const creditTo = event.type === 'TRANSFER' && event.rail === 'INTERNAL' ? event.counterparty.account_id : undefined;
    if (decision === 'APPROVE') {
      this.credit(account, -event.amount);
      if (creditTo) this.credit(creditTo, event.amount);
    } else if (decision === 'HOLD') {
      this.credit(account, -event.amount);
      this.openHolds.set(event.seq, { account, amount: event.amount, creditTo });
      this.holdsPerHour.set(hour, held + 1);
    }
    return answer(decision, reasons, { matched_rules: rules.matched, actions, facts });
  }

  private credit(account: string, amount: number): void {
    this.balances.set(account, this.balances.get(account)! + amount);
  }
}

function explain(decision: Decision, reasons: string[], matched: string[]): string {
  const why = matched.length ? `rules ${matched.join(', ')} matched` : 'no rule matched';
  return `${decision}: ${reasons.join(', ')} (${why}).`;
}
