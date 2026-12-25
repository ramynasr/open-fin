import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../../../db/client.ts';
import { entryCreate, entryUpdate, goalCreate, goalUpdate } from '../../../shared/goals.ts';
import { idSchema } from '../../../shared/ids.ts';
import { checkNotices, registerNoticeKind } from '../../lib/notices.ts';
import { validate } from '../../lib/validate.ts';
import { goalReached } from './notices.ts';
import {
  addEntry,
  createGoal,
  deleteEntry,
  deleteGoal,
  listGoals,
  readGoal,
  updateEntry,
  updateGoal,
} from './service.ts';

registerNoticeKind(goalReached);

/** Looks whether a goal is reached now, or no longer is, and hands the answer on. */
function told<Answer>(db: Db, answer: Answer): Answer {
  checkNotices(db, { only: [goalReached.id] });
  return answer;
}

const param = validate('param', z.object({ goalId: idSchema }));
const entryParam = validate('param', z.object({ goalId: idSchema, entryId: idSchema }));

export const goalsRoutes = new Hono()
  .get('/', (c) => c.json(listGoals(c.var.db)))
  .post('/', validate('json', goalCreate), (c) =>
    c.json(told(c.var.db, createGoal(c.var.db, c.req.valid('json'))), 201),
  )
  .get('/:goalId', param, (c) => c.json(readGoal(c.var.db, c.req.valid('param').goalId)))
  .patch('/:goalId', param, validate('json', goalUpdate), (c) =>
    c.json(told(c.var.db, updateGoal(c.var.db, c.req.valid('param').goalId, c.req.valid('json')))),
  )
  .delete('/:goalId', param, (c) => {
    deleteGoal(c.var.db, c.req.valid('param').goalId);
    return c.body(null, 204);
  })
  .post('/:goalId/entries', param, validate('json', entryCreate), (c) =>
    c.json(
      told(c.var.db, addEntry(c.var.db, c.req.valid('param').goalId, c.req.valid('json'))),
      201,
    ),
  )
  .patch('/:goalId/entries/:entryId', entryParam, validate('json', entryUpdate), (c) => {
    const { goalId, entryId } = c.req.valid('param');
    return c.json(told(c.var.db, updateEntry(c.var.db, goalId, entryId, c.req.valid('json'))));
  })
  .delete('/:goalId/entries/:entryId', entryParam, (c) => {
    const { goalId, entryId } = c.req.valid('param');
    return c.json(told(c.var.db, deleteEntry(c.var.db, goalId, entryId)));
  });
