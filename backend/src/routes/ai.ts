import { Router } from 'express';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { asyncHandler, badRequest } from '../lib/errors';
import { authRequired, requireOwner } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { getAiSettingsView, getMonthlyUsage, testProviderConnection, updateAiSettings, normalizeProviderId } from '../services/ai';

export const aiRouter = Router();

const providerSchema = z.object({
  provider: z.string().min(1).max(40),
  name: z.string().max(80).nullable().optional(),
  protocol: z.enum(['openai_compatible', 'anthropic']).nullable().optional(),
  baseUrl: z.string().max(500).nullable().optional(),
  apiKey: z.string().max(500).nullable().optional(),
  clearKey: z.boolean().optional(),
  model: z.string().max(120).nullable().optional(),
  enabled: z.boolean().optional(),
  priority: z.coerce.number().int().min(0).max(999).nullable().optional()
});

const updateSchema = z.object({
  defaultProvider: z.string().min(1).max(40),
  defaultModel: z.string().max(120),
  fallbackEnabled: z.boolean(),
  monthlyBudgetUsd: z.coerce.number().min(0).max(100000),
  providers: z.array(providerSchema).max(20).optional()
});

function providerParam(value: string): string {
  const id = normalizeProviderId(value);
  if (!id) throw badRequest('Invalid provider id', 'provider');
  return id;
}

aiRouter.get('/settings', authRequired, requireOwner, asyncHandler(async (_req: Request, res: Response) => {
  res.json(await getAiSettingsView());
}));

aiRouter.put('/settings', authRequired, requireOwner, validateBody(updateSchema), asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as z.infer<typeof updateSchema>;
  const view = await updateAiSettings(req.auth!.user.id, {
    ...body,
    defaultProvider: providerParam(body.defaultProvider),
    providers: body.providers?.map((entry) => ({ ...entry, provider: providerParam(entry.provider), protocol: entry.protocol ?? undefined }))
  });
  res.json(view);
}));

aiRouter.post('/providers/:provider/test', authRequired, requireOwner, asyncHandler(async (req: Request, res: Response) => {
  const provider = providerParam(req.params.provider as string);
  res.json(await testProviderConnection(req.auth!.user.id, provider));
}));

aiRouter.get('/usage', authRequired, requireOwner, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ usage: await getMonthlyUsage() });
}));
