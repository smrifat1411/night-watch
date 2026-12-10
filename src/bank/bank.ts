import { MONEY_IN, type EventOf, type NightEvent } from '../decide/event.schema.js';

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

type Config = EventOf<'SESSION_START'>['config'];
type MoneyEvent = Extract<NightEvent, { amount: number }>;
type Decision = 'APPROVE' | 'HOLD' | 'DECLINE';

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
  private readonly processed = new Map<number, NightEvent>();
  private readonly fraudPayees = new Set<string>();
  private ruleset: Record<string, unknown> | undefined;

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
    this.processed.set(event.seq, event);
    return reply;
  }

  private apply(event: NightEvent): Reply {
    switch (event.type) {
      case 'SESSION_START':
        return this.load(event.config.rules);
      case 'RULES_UPDATE':
        return this.load(event.rules);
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

  // ponytail: stores the raw ruleset and answers its default until the rule engine lands (RL §1.8 failure path too).
  private load(ruleset: Record<string, unknown>): Reply {
    this.ruleset = ruleset;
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
    const ref = this.processed.get(event.ref_seq);
    if (event.verdict === 'FRAUD' && ref?.type === 'TRANSFER') this.fraudPayees.add(ref.counterparty.account_id);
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

    const rules = this.evaluate();
    let decision = rules.decision;
    let reasons = rules.reasons;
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
    return answer(decision, reasons, { matched_rules: rules.matched, actions, facts: rules.facts });
  }

  private evaluate(): { decision: Decision; reasons: string[]; matched: string[]; freeze: boolean; facts: object } {
    const fallback = this.ruleset?.default as { decision: Decision; reason: string } | undefined;
    return {
      decision: fallback?.decision ?? 'APPROVE',
      reasons: [fallback?.reason ?? 'NONE'],
      matched: [],
      freeze: false,
      facts: {},
    };
  }

  private credit(account: string, amount: number): void {
    this.balances.set(account, this.balances.get(account)! + amount);
  }
}

function explain(decision: Decision, reasons: string[], matched: string[]): string {
  const why = matched.length ? `rules ${matched.join(', ')} matched` : 'no rule matched';
  return `${decision}: ${reasons.join(', ')} (${why}).`;
}
