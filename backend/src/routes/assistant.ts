import { Router } from 'express';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { asyncHandler } from '../lib/errors';
import { authRequired, requirePermission } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { answerBusinessQuestion } from '../services/assistant';

export const assistantRouter = Router();

const askSchema = z.object({
  question: z.string().min(2, 'Ask a question').max(300)
});

assistantRouter.post(
  '/ask',
  authRequired,
  requirePermission('reports.view'),
  validateBody(askSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof askSchema>;
    res.json(await answerBusinessQuestion(req.auth!.user, body.question));
  })
);
