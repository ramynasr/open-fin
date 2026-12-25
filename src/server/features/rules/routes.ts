import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import { ruleOfferRequest } from '../../../shared/rule-offer.ts';
import { ruleTemplatesAdd } from '../../../shared/rule-templates.ts';
import {
  type RuleRunCounts,
  ruleApplyRequest,
  ruleCreate,
  ruleMove,
  rulePreviewRequest,
  ruleUpdate,
} from '../../../shared/rules.ts';
import { emit, registerListener } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { planOffer } from './offer.ts';
import { applyRules, countUses, previewRules, runOnDrafts, runOnNew } from './run.ts';
import { createRule, deleteRule, listRules, moveRule, updateRule } from './service.ts';
import { addTemplates, listTemplates } from './templates.ts';

registerListener(
  'import.normalise',
  ({ db, drafts, slowRuleIds }) => runOnDrafts(db, drafts, slowRuleIds),
  {
    ...{ name: 'run rules', phase: 'rules' },
  },
);
registerListener(
  'transactions.changed',
  async ({ db, newIds = [], ruleIds = [] }) => {
    if (newIds.length > 0) await runOnNew(db, newIds);
    countUses(db, ruleIds);
  },
  { name: 'run rules', phase: 'rules' },
);

const param = validate('param', z.object({ id: idSchema }));

export const rulesRoutes = new Hono()
  .get('/', (c) => c.json(listRules(c.var.db)))
  .post('/', validate('json', ruleCreate), (c) =>
    c.json(createRule(c.var.db, c.req.valid('json')), 201),
  )
  .post('/preview', validate('json', rulePreviewRequest), async (c) =>
    c.json(await previewRules(c.var.db, c.req.valid('json'), c.req.raw.signal)),
  )
  .get('/offer', validate('query', ruleOfferRequest), async (c) =>
    c.json(await planOffer(c.var.db, c.req.valid('query'))),
  )
  .get('/templates', async (c) => c.json(await listTemplates(c.var.db, c.req.raw.signal)))
  .post('/templates', validate('json', ruleTemplatesAdd), (c) =>
    c.json(addTemplates(c.var.db, c.req.valid('json').keys), 201),
  )
  .post('/apply', validate('json', ruleApplyRequest), async (c) => {
    const { db } = c.var;
    const { counts, changedIds } = await applyRules(db, c.req.valid('json'));
    if (changedIds.length > 0) {
      await emit('transactions.changed', { db, transactionIds: changedIds, source: 'rule' });
    }
    return c.json<RuleRunCounts>(counts);
  })
  .patch('/:id', param, validate('json', ruleUpdate), (c) =>
    c.json(updateRule(c.var.db, c.req.valid('param').id, c.req.valid('json'))),
  )
  .post('/:id/move', param, validate('json', ruleMove), (c) => {
    moveRule(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .delete('/:id', param, (c) => {
    deleteRule(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  });
