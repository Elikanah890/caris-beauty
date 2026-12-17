'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BarChart3,
  Bot,
  CheckCheck,
  Lightbulb,
  Loader2,
  Package,
  Paperclip,
  Plus,
  Send,
  Settings2,
  ShoppingBasket,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  TriangleAlert
} from 'lucide-react';
import { Textarea } from '@/components/ui/input';
import { PermissionGate } from '@/components/permission-gate';
import { AssistantSettings, type AssistantStyle } from '@/components/assistant/assistant-settings';
import { useAuthStore } from '@/store/auth-store';
import { apiRequest } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import type { AiSettingsResponse, AssistantAnswer } from '@/lib/types';

const SUGGESTIONS = [
  { label: 'How much profit did we make today?', icon: TrendingUp, color: 'bg-[#fff1dd] text-[#e08e00]' },
  { label: 'Which products are low stock?', icon: Package, color: 'bg-[#e8f5e9] text-[#2f8a43]' },
  { label: 'Which products are expiring soon?', icon: TriangleAlert, color: 'bg-[#fdecec] text-[#d9534f]' },
  { label: 'Which products are making losses?', icon: TrendingDown, color: 'bg-[#eaf3fb] text-[#3b82c4]' },
  { label: "Show today's sales and expenses", icon: BarChart3, color: 'bg-[#f3eefe] text-[#8b5cf6]' }
];

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  createdAt?: string;
}

interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt?: string;
}

function cleanAnswer(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function BotAvatar() {
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#FFE3C2] to-[#FFC98F] text-[#c96a00]">
      <Bot size={18} />
    </span>
  );
}

function AssistantContent() {
  const user = useAuthStore((state) => state.user);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [aiView, setAiView] = useState<AiSettingsResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [style, setStyle] = useState<AssistantStyle>('balanced');
  const [businessContext, setBusinessContext] = useState(true);
  const [greetingTime] = useState(() => new Date().toISOString());
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const displayName = user?.name?.trim() || 'there';
  const firstName = displayName.split(/\s+/)[0];
  const initials = displayName
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  useEffect(() => {
    const savedStyle = window.localStorage.getItem('duka_ai_style');
    if (savedStyle === 'balanced' || savedStyle === 'concise' || savedStyle === 'detailed') {
      setStyle(savedStyle);
    }
    const savedContext = window.localStorage.getItem('duka_ai_context');
    if (savedContext === 'off') setBusinessContext(false);
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  const loadConversations = useCallback(async () => {
    try {
      const res = await apiRequest<{ conversations: ConversationSummary[] }>('/assistant/conversations');
      setConversations(res.conversations ?? []);
    } catch {
      // ignore history load errors
    }
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (user?.role !== 'owner') return;
    let cancelled = false;
    setAiLoading(true);
    (async () => {
      try {
        const view = await apiRequest<AiSettingsResponse>('/ai/settings');
        if (!cancelled) setAiView(view);
      } catch {
        // ignore settings load errors
      } finally {
        if (!cancelled) setAiLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.role]);

  const changeStyle = (next: AssistantStyle) => {
    setStyle(next);
    window.localStorage.setItem('duka_ai_style', next);
  };

  const changeBusinessContext = (value: boolean) => {
    setBusinessContext(value);
    window.localStorage.setItem('duka_ai_context', value ? 'on' : 'off');
  };

  const ask = async (value = question) => {
    const text = value.trim();
    if (!text || loading) return;
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('Connect to the internet to use the assistant.');
      return;
    }

    const history = messages.slice(-8).map((message) => ({
      role: message.role,
      content: message.content
    }));
    const now = new Date().toISOString();
    setMessages((current) => [...current, { role: 'user', content: text, createdAt: now }]);
    setQuestion('');
    setLoading(true);
    try {
      const result = await apiRequest<AssistantAnswer & { conversationId?: string }>('/assistant/ask', {
        method: 'POST',
        body: { question: text, history, conversationId, style, businessContext }
      });
      if (result.conversationId) setConversationId(result.conversationId);
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          content: cleanAnswer(result.answer),
          createdAt: new Date().toISOString()
        }
      ]);
      void loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not answer that question');
    } finally {
      setLoading(false);
    }
  };

  const startNewChat = () => {
    setMessages([]);
    setConversationId(null);
    setQuestion('');
    setError(null);
  };

  const openConversation = async (id: string) => {
    if (loading) return;
    setError(null);
    try {
      const res = await apiRequest<{ messages: StoredMessage[] }>(`/assistant/conversations/${id}`);
      const loaded = (res.messages ?? [])
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .map((message) => ({
          role: message.role as 'user' | 'assistant',
          content: cleanAnswer(message.content),
          createdAt: message.createdAt
        }));
      setConversationId(id);
      setMessages(loaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load that conversation');
    }
  };

  const deleteRecentChat = async (id: string) => {
    if (deletingId) return;
    if (!window.confirm('Delete this chat?')) return;
    setDeletingId(id);
    try {
      await apiRequest(`/assistant/conversations/${id}`, { method: 'DELETE' });
      setConversations((current) => current.filter((entry) => entry.id !== id));
      if (conversationId === id) startNewChat();
      toast.success('Chat deleted');
    } catch (err) {
      toast.error('Could not delete chat', err instanceof Error ? err.message : undefined);
    } finally {
      setDeletingId(null);
    }
  };

  const focusProviderSettings = () => {
    const el = document.getElementById('ai-provider-select');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    (el as HTMLElement).focus();
  };

  const activeProvider = aiView?.providers.find(
    (entry) => entry.provider === aiView.settings.defaultProvider
  );
  const usage = aiView?.usage;
  const budget = aiView?.settings.monthlyBudgetUsd ?? 0;
  const cost = usage?.estimatedCostUsd ?? 0;
  const usedPct = budget > 0 ? Math.min(100, Math.round((cost / budget) * 100)) : null;
  const remaining = budget > 0 ? Math.max(0, budget - cost) : null;

  return (
    <div className="mx-auto grid max-w-[1440px] gap-4 xl:h-[calc(100dvh-7rem)] xl:grid-cols-[330px_minmax(0,1fr)]">
      <aside className="order-2 flex min-h-0 flex-col gap-3 xl:order-1 xl:overflow-y-auto xl:pr-1">
        <div className="rounded-3xl border border-[#f0e4d6] bg-white/80 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FFE3C2] to-[#FFC98F] text-[#c96a00]">
              <Sparkles size={22} />
            </span>
            <div>
              <p className="font-display text-lg font-semibold leading-tight text-[#2f2520]">AI Assistant</p>
              <p className="text-[11px] text-[#8a7463]">Your Business Intelligence Partner</p>
            </div>
          </div>
        </div>

        {user?.role === 'owner' && (
          <div className="rounded-3xl border border-[#f0e4d6] bg-white/80 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#eef7ee] text-[#2f8a43]">
                  <Bot size={18} />
                </span>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#8a7463]">
                    Current Provider
                  </p>
                  <p className="text-sm font-semibold text-[#2f2520]">
                    {activeProvider?.label ?? (aiView ? aiView.settings.defaultProvider : 'Loading...')}
                  </p>
                </div>
              </div>
              <span className="rounded-full bg-[#e8f5e9] px-2.5 py-1 text-[10px] font-semibold text-[#2f8a43]">
                {aiView?.usage.budgetExceeded ? 'Limit reached' : activeProvider && !activeProvider.configured ? 'Not connected' : 'Active'}
              </span>
            </div>
            <p className="mt-3 truncate text-xs font-medium text-[#6f6055]">
              {aiView?.settings.defaultModel || 'Not configured'}
            </p>
            {aiView && usage ? (
              <>
                <p className="mt-2 text-[11px] text-[#8a7463]">
                  {usedPct !== null
                    ? `Remaining: $${remaining?.toFixed(2)} of $${budget.toFixed(2)}`
                    : `${usage.calls} calls this month · $${usage.estimatedCostUsd.toFixed(4)}`}
                </p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#f1e7db]">
                  <div
                    className="h-full rounded-full bg-[#f59e0b] transition-all"
                    style={{ width: `${usedPct ?? 0}%` }}
                  />
                </div>
                <p className="mt-1 text-right text-[10px] text-[#9a8a7d]">
                  {usedPct !== null ? `${usedPct}% used` : 'No monthly limit'}
                </p>
              </>
            ) : (
              <div className="mt-2 h-1.5 w-full animate-pulse rounded-full bg-[#f1e7db]" />
            )}
            <button
              type="button"
              onClick={focusProviderSettings}
              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#f0e4d6] bg-white px-3 py-2 text-[11px] font-semibold text-[#6f4e37] transition hover:bg-[#fff7ec]"
            >
              <Settings2 size={13} /> Change Provider
            </button>
          </div>
        )}

        {user?.role === 'owner' && (
          <AssistantSettings
            view={aiView}
            loading={aiLoading}
            onUpdated={setAiView}
            style={style}
            onStyleChange={changeStyle}
            businessContext={businessContext}
            onBusinessContextChange={changeBusinessContext}
          />
        )}

        {conversations.length > 0 && (
          <div className="rounded-3xl border border-[#f0e4d6] bg-white/80 p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-[#2f2520]">Recent chats</p>
              <button
                type="button"
                onClick={startNewChat}
                className="flex items-center gap-1 text-[10px] font-semibold text-[#d98200]"
              >
                <Plus size={12} /> New
              </button>
            </div>
            <div className="mt-2 space-y-1">
              {conversations.slice(0, 10).map((conversation) => (
                <div
                  key={conversation.id}
                  className={`flex items-center gap-1 rounded-xl transition ${
                    conversationId === conversation.id
                      ? 'bg-[#fff1dd]'
                      : 'hover:bg-[#fff7ec]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void openConversation(conversation.id)}
                    className={`min-w-0 flex-1 truncate px-2.5 py-2 text-left text-[11px] ${
                      conversationId === conversation.id
                        ? 'font-semibold text-[#8a5a00]'
                        : 'text-[#6f6055]'
                    }`}
                  >
                    {conversation.title || 'New chat'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteRecentChat(conversation.id)}
                    disabled={deletingId === conversation.id}
                    aria-label="Delete chat"
                    title="Delete chat"
                    className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#b6a595] transition hover:bg-[#fbecef] hover:text-berry"
                  >
                    {deletingId === conversation.id ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Trash2 size={12} />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>

      <main className="order-1 flex min-h-[620px] flex-col gap-3 xl:order-2 xl:min-h-0">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[#f0e4d6] bg-white/80 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FFE3C2] to-[#FFC98F] text-[#c96a00]">
              <Sparkles size={22} />
            </span>
            <div>
              <h1 className="font-display text-2xl font-semibold leading-none text-[#2f2520] sm:text-[28px]">
                AI Assistant
              </h1>
              <p className="mt-1 text-xs text-[#7a6a60]">
                Ask about sales, profit, stock, debts, losses, and get smart insights for your business.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {user?.role === 'owner' && (
              <button
                type="button"
                onClick={focusProviderSettings}
                className="flex items-center gap-1.5 rounded-full border border-[#eadfce] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#4f4138] transition hover:bg-[#fff7ec]"
              >
                <Settings2 size={13} /> AI Provider Settings
              </button>
            )}
            <div className="flex items-center gap-2 rounded-full border border-[#f0e4d6] bg-white px-2.5 py-1">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#2f2520] text-[10px] font-semibold text-white">
                {initials}
              </span>
              <span className="text-xs font-semibold text-[#2f2520]">{firstName}</span>
            </div>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-3xl border border-[#f5e2cc] bg-gradient-to-r from-[#FFF7EC] via-[#FFF1DF] to-[#FFE7CC] px-4 py-4 sm:px-5">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FFE3C4] text-[#e08e00]">
              <Lightbulb size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#2f2520]">Quick Suggestions</p>
              <p className="mt-0.5 text-[11px] text-[#8a7463]">Click on any suggestion to get started:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {SUGGESTIONS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => void ask(item.label)}
                      disabled={loading}
                      className="flex items-center gap-2 rounded-full border border-[#f0e4d6] bg-white/90 px-3 py-2 text-left text-[11px] font-medium leading-tight text-[#4f4138] transition hover:bg-white disabled:opacity-50"
                    >
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${item.color}`}>
                        <Icon size={12} />
                      </span>
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <span className="hidden h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-[#FFDDB8]/70 text-[#e08e00] sm:flex">
              <ShoppingBasket size={34} />
            </span>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col rounded-3xl border border-[#f0e4d6] bg-white p-4 sm:p-5">
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="space-y-5">
              <div className="flex items-start gap-3">
                <BotAvatar />
                <div className="max-w-[85%]">
                  <div className="rounded-2xl rounded-tl-md border border-[#f3e4d2] bg-[#FFF7EE] px-4 py-3 text-sm leading-6 text-[#2f2520]">
                    <p className="font-semibold">Hello {firstName}! 👋</p>
                    <p className="mt-1 text-[#4f4138]">
                      I&apos;m your AI Business Assistant. I can help you with sales reports, inventory
                      insights, profit analysis and more. What would you like to know today?
                    </p>
                  </div>
                  <p className="mt-1 text-[10px] text-[#9a8a7d]">{formatTime(greetingTime)}</p>
                </div>
              </div>

              {messages.map((message, index) => (
                <div key={`${message.role}-${index}`}>
                  {message.role === 'user' ? (
                    <div className="flex items-start justify-end gap-3">
                      <div className="max-w-[80%] text-right">
                        <div className="rounded-2xl rounded-tr-md bg-[#FFE3C4] px-4 py-3 text-sm leading-6 text-[#2f2520]">
                          {message.content}
                        </div>
                        <p className="mt-1 inline-flex items-center gap-1 text-[10px] text-[#9a8a7d]">
                          {formatTime(message.createdAt)}
                          <CheckCheck size={12} className="text-[#3b82c4]" />
                        </p>
                      </div>
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#2f2520] text-[9px] font-semibold text-white">
                        {initials}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-start gap-3">
                      <BotAvatar />
                      <div className="max-w-[88%]">
                        <div className="whitespace-pre-wrap rounded-2xl rounded-tl-md border border-[#f0e4d6] bg-white px-4 py-3 text-[14px] leading-7 text-[#2f2520]">
                          {message.content}
                        </div>
                        <p className="mt-1 text-[10px] text-[#9a8a7d]">{formatTime(message.createdAt)}</p>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {loading && (
                <div className="flex items-start gap-3">
                  <BotAvatar />
                  <div className="flex items-center gap-2 rounded-2xl rounded-tl-md border border-[#f0e4d6] bg-[#FFF7EE] px-4 py-3 text-xs text-[#7a6a60]">
                    <Loader2 size={14} className="animate-spin" /> Thinking...
                  </div>
                </div>
              )}
              <div ref={endRef} />
            </div>
          </div>

          {error && (
            <p className="mt-3 rounded-xl bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">{error}</p>
          )}

          <div className="mt-3 flex items-end gap-2 rounded-2xl border border-[#f0e4d6] bg-white p-2 shadow-[0_6px_18px_rgba(72,52,34,0.05)]">
            <button
              type="button"
              aria-label="Attach"
              className="mb-1 hidden h-9 w-9 items-center justify-center rounded-full text-[#b8a693] sm:flex"
            >
              <Paperclip size={17} />
            </button>
            <Textarea
              ref={inputRef}
              rows={1}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder='Ask anything... e.g. "Show me top selling products" or "Generate monthly report"'
              className="min-h-[42px] flex-1 resize-none border-0 bg-transparent px-1 py-2 text-sm shadow-none focus-visible:ring-0"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void ask();
                }
              }}
            />
            <button
              type="button"
              aria-label="Suggest"
              onClick={() => inputRef.current?.focus()}
              className="mb-1 hidden h-9 w-9 items-center justify-center rounded-full text-[#f59e0b] sm:flex"
            >
              <Sparkles size={17} />
            </button>
            <button
              type="button"
              onClick={() => void ask()}
              disabled={loading || !question.trim()}
              className="mb-0.5 flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#f59e0b] px-4 text-xs font-semibold text-white transition hover:bg-[#e08e00] disabled:opacity-40"
            >
              {loading ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={15} />}
              Send
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function AssistantPage() {
  return (
    <PermissionGate flag="reports.view">
      <AssistantContent />
    </PermissionGate>
  );
}
