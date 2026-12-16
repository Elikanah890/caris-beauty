import { Router } from 'express';
import type { Request, Response } from 'express';
import { asyncHandler } from '../lib/errors';
import { authRequired, requireOwner } from '../middleware/auth';
import { getMonitoringAlerts } from '../services/monitoring';

export const monitoringRouter = Router();

monitoringRouter.get(
  '/alerts',
  authRequired,
  requireOwner,
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(await getMonitoringAlerts());
  })
);
