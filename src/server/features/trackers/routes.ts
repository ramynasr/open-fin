import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import { trackerCreate, trackerMove, trackerUpdate } from '../../../shared/trackers.ts';
import { validate } from '../../lib/validate.ts';
import {
  createTracker,
  deleteTracker,
  listTrackers,
  moveTracker,
  readTracker,
  updateTracker,
} from './service.ts';

const param = validate('param', z.object({ id: idSchema }));

export const trackersRoutes = new Hono()
  .get('/', (c) => c.json(listTrackers(c.var.db)))
  .get('/:id', param, (c) => c.json(readTracker(c.var.db, c.req.valid('param').id)))
  .post('/', validate('json', trackerCreate), (c) =>
    c.json(createTracker(c.var.db, c.req.valid('json')), 201),
  )
  .patch('/:id', param, validate('json', trackerUpdate), (c) => {
    updateTracker(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .post('/:id/move', param, validate('json', trackerMove), (c) => {
    moveTracker(c.var.db, c.req.valid('param').id, c.req.valid('json').to);
    return c.body(null, 204);
  })
  .delete('/:id', param, (c) => {
    deleteTracker(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  });
