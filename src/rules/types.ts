export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE';
export type Reason =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';
export type Op =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains_any'
  | 'is_missing';
export type Value = string | number | boolean | null;

/** RL §1.1. */
export type Condition =
  | { fact: string; op: Op; value: Value | Value[] }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

/** A ruleset as the desk sends it (RL §1.1). */
export interface Ruleset {
  version: string;
  default: { decision: Decision; reason: Reason };
  rules: { id: string; priority: number; enabled: boolean; text: string }[];
}

/** RL §1.2. */
export interface CompiledRule {
  id: string;
  when: Condition;
  then: { decision: Decision; reason: Reason; freeze: boolean };
  stop: boolean;
}

/** Enabled rules in evaluation order. `skipped` lists rule ids whose text could not be read. */
export interface CompiledRuleset {
  version: string;
  default: Ruleset['default'];
  rules: CompiledRule[];
  skipped: string[];
}

/** Built-in facts and features by keyword, null when missing (PS §8.2). */
export type Facts = Record<string, Value>;

export interface NightHistory {
  /** Every valid, non-duplicate event processed tonight before this one, in seq order, whatever its decision (RL §1.6). */
  events: readonly object[];
  /** Available balance of the event's account_id just before it (PS §10.1); the value of account.balance. */
  balance: number | null;
}

/** The rule engine's answer for step 4 of PS §10.2. */
export interface EvalResult {
  decision: Decision;
  reasons: Reason[];
  /** Ids of the matched rules, in evaluation order. */
  matched: string[];
  /** The final decision is DECLINE and a matched DECLINE rule freezes (PS §10.2 step 6). */
  freeze: boolean;
}
