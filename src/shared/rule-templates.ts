import { z } from 'zod';
import type { RuleActions, RuleConditions } from './rules.ts';

/* Rules for texts that many Canadian banks write, for the owner to pick from. */

export const templateKeys = [
  ...(['etransfer_sent', 'etransfer_received', 'preauthorised_debit', 'bill_payment'] as const),
  ...(['cash_withdrawal', 'bank_fee', 'conversion_fee', 'interest_charged'] as const),
  ...(['interest_earned', 'pay', 'mortgage', 'card_payment'] as const),
] as const;
export type TemplateKey = (typeof templateKeys)[number];

/** `POST /api/rules/templates` makes a rule of each. It answers with the rules it has added. */
export const ruleTemplatesAdd = z.strictObject({
  keys: z.array(z.enum(templateKeys)).min(1, 'Choose a template').max(templateKeys.length),
});

/** One of `GET /api/rules/templates`: the rule it would make now. */
export interface RuleTemplate {
  key: TemplateKey;
  name: string;
  /** A made-up bank text that it finds. */
  example: string;
  conditions: RuleConditions;
  /** Without the category in `leftOut`. */
  actions: RuleActions;
  /** The category it is meant to give, and why it gives none. */
  leftOut: { name: string; why: 'gone' | 'hidden' } | null;
  /** How many transactions it would match now, or null when that took too long to find out. */
  matched: number | null;
  /** The first few payees that it would take from the texts of those transactions. */
  payees: string[];
  /** The rule that looks for the same already. The template is then not offered. */
  ruleId: string | null;
}
