import { Router } from 'express';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { asyncHandler } from '../lib/errors';
import { authRequired, requirePermission } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { answerBusinessQuestion, getAssistantConversationMessages, listAssistantConversations } from '../services/assistant';
import { deleteConversation } from '../services/assistantConversations';

export const assistantRouter = Router();

const historySchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(1500)
});

const askSchema = z.object({
  question: z.string().min(2, 'Ask a question').max(500),
  history: z.array(historySchema).max(10).optional(),
  conversationId: z.string().uuid().optional().nullable(),
  style: z.enum(['balanced', 'concise', 'detailed']).optional(),
  businessContext: z.boolean().optional()
});

assistantRouter.post(
  '/ask',
  authRequired,
  requirePermission('reports.view'),
  validateBody(askSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof askSchema>;
    res.json(
      await answerBusinessQuestion(req.auth!.user, body.question, body.history ?? [], body.conversationId ?? null, {
        style: body.style,
        businessContext: body.businessContext
      })
    );
  })
);

assistantRouter.get(
  '/conversations',
  authRequired,
  requirePermission('reports.view'),
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ conversations: await listAssistantConversations(req.auth!.user.id) });
  })
);

assistantRouter.get(
  '/conversations/:id',
  authRequired,
  requirePermission('reports.view'),
  asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!id) return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Conversation id is required' } });
    const messages = await getAssistantConversationMessages(req.auth!.user.id, id);
    if (!messages) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found' } });
    res.json({ messages });
  })
);

assistantRouter.delete(
  '/conversations/:id',
  authRequired,
  requirePermission('reports.view'),
  asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!id) return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Conversation id is required' } });
    const deleted = await deleteConversation(req.auth!.user.id, id);
    if (!deleted) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found' } });
    res.json({ deleted: true });
  })
);
