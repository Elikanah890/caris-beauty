import { db } from '../db';
import { uuid } from '../lib/ids';

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  provider: string | null;
  model: string | null;
  intent: string | null;
  data_json: unknown;
  created_at: string;
}

export async function listConversations(userId: string, limit = 30) {
  const rows = (await db('ai_conversations')
    .where({ user_id: userId })
    .orderBy('updated_at', 'desc')
    .limit(limit)
    .select('id', 'title', 'created_at', 'updated_at')) as ConversationRow[];
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

export async function createConversation(userId: string, title = 'New chat') {
  const id = uuid();
  const now = new Date().toISOString();
  await db('ai_conversations').insert({
    id,
    user_id: userId,
    title: title.slice(0, 120) || 'New chat',
    created_at: now,
    updated_at: now
  });
  return { id, title: title.slice(0, 120) || 'New chat', createdAt: now, updatedAt: now };
}

export async function getConversation(userId: string, conversationId: string) {
  const row = (await db('ai_conversations')
    .where({ id: conversationId, user_id: userId })
    .first()) as ConversationRow | undefined;
  return row ?? null;
}

export async function getConversationMessages(userId: string, conversationId: string, limit = 100) {
  const conv = await getConversation(userId, conversationId);
  if (!conv) return null;
  const rows = (await db('ai_messages')
    .where({ conversation_id: conversationId })
    .orderBy('created_at', 'asc')
    .limit(limit)
    .select('id', 'role', 'content', 'provider', 'model', 'intent', 'data_json', 'created_at')) as MessageRow[];
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    provider: row.provider,
    model: row.model,
    intent: row.intent,
    data: row.data_json ?? undefined,
    createdAt: row.created_at
  }));
}

export async function appendMessage(input: {
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  provider?: string | null;
  model?: string | null;
  intent?: string | null;
  data?: unknown;
}) {
  const id = uuid();
  await db('ai_messages').insert({
    id,
    conversation_id: input.conversationId,
    role: input.role,
    content: input.content,
    provider: input.provider ?? null,
    model: input.model ?? null,
    intent: input.intent ?? null,
    data_json: input.data ?? null
  });
  await db('ai_conversations')
    .where({ id: input.conversationId })
    .update({ updated_at: db.fn.now() });
  return id;
}

export async function touchConversationTitle(conversationId: string, title: string) {
  await db('ai_conversations')
    .where({ id: conversationId })
    .update({ title: title.slice(0, 120), updated_at: db.fn.now() });
}

export async function deleteConversation(userId: string, conversationId: string) {
  const deleted = await db('ai_conversations')
    .where({ id: conversationId, user_id: userId })
    .delete();
  return deleted > 0;
}
