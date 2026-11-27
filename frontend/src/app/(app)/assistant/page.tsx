'use client';

import { useState } from 'react';
import { Copy, Loader2, Send, Sparkles } from 'lucide-react';
import { PageHeader } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { PermissionGate } from '@/components/permission-gate';
import { toast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/api';
import { t } from '@/lib/strings';
import type { AssistantAnswer } from '@/lib/types';

const STARTERS = [
  'How much did we sell today?',
  'Which products are selling best?',
  'Which customers have outstanding debts?',
  'Which products need restocking?',
  'What was our profit this month?',
  'Generate a WhatsApp promotion for new products'
];

function AssistantContent() {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = async (value = question) => {
    const text = value.trim();
    if (!text) return;
    setQuestion(text);
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('The assistant needs internet to read the latest shop data.');
      return;
    }
    setLoading(true);
    try {
      const result = await apiRequest<AssistantAnswer>('/assistant/ask', {
        method: 'POST',
        body: { question: text }
      });
      setAnswer(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not answer that question');
    } finally {
      setLoading(false);
    }
  };

  const copyPromotion = async () => {
    const message = answer?.data?.message;
    if (typeof message !== 'string') return;
    try {
      await navigator.clipboard.writeText(message);
      toast.success('Promotion copied', 'Paste it into WhatsApp when you are ready.');
    } catch {
      toast.error('Could not copy the message');
    }
  };

  return (
    <div>
      <PageHeader
        eyebrow="AI foundation"
        title={t.nav.assistant}
        subtitle="Ask about sales, profit, stock, debts or draft a WhatsApp promotion. Read-only."
      />

      <div className="grid gap-4 lg:grid-cols-[1.4fr_0.6fr]">
        <div className="surface p-4">
          <div className="flex flex-wrap gap-2">
            {STARTERS.map((starter) => (
              <Button
                key={starter}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void ask(starter)}
                disabled={loading}
              >
                {starter}
              </Button>
            ))}
          </div>

          <div className="mt-4">
            <Textarea
              rows={3}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask a business question…"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void ask();
                }
              }}
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <p className="text-[10px] text-muted">
                Uses approved read-only reports. It cannot change sales, stock, prices or debts.
              </p>
              <Button onClick={() => void ask()} disabled={loading || !question.trim()}>
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send size={15} />}
                Ask
              </Button>
            </div>
          </div>

          {error && (
            <p className="mt-3 rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
              {error}
            </p>
          )}

          <div className="mt-4 rounded-2xl border border-line bg-white p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-brand-700">
              <Sparkles size={15} /> Assistant
            </div>
            {loading ? (
              <div className="mt-3 space-y-2">
                <div className="h-3 w-3/4 animate-pulse rounded bg-cream" />
                <div className="h-3 w-full animate-pulse rounded bg-cream" />
                <div className="h-3 w-2/3 animate-pulse rounded bg-cream" />
              </div>
            ) : answer ? (
              <div className="mt-3">
                <p className="whitespace-pre-line text-sm leading-relaxed text-ink">{answer.answer}</p>
                {answer.intent === 'promotion' && typeof answer.data?.message === 'string' && (
                  <Button variant="outline" className="mt-3" onClick={() => void copyPromotion()}>
                    <Copy size={14} /> Copy promotion
                  </Button>
                )}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted">
                Ask a question above, or tap a suggestion. Answers are based on the current shop data.
              </p>
            )}
          </div>
        </div>

        <div className="surface h-fit p-4">
          <h2 className="text-sm font-semibold text-ink">What this assistant can do</h2>
          <ul className="mt-3 space-y-2 text-xs text-muted">
            <li>• Sales and revenue summaries</li>
            <li>• Profit and expense totals</li>
            <li>• Best-selling products</li>
            <li>• Low-stock and restock suggestions</li>
            <li>• Outstanding customer debts (with debt permission)</li>
            <li>• Draft WhatsApp promotions and announcements</li>
          </ul>
          <div className="mt-4 rounded-xl border border-[#f2dfb5] bg-[#fdf3dd] p-3 text-[11px] leading-relaxed text-[#8b681f]">
            This is a safe, rule-based foundation. It never executes generated SQL, never exposes
            credentials and never changes data. A future WhatsApp Business API or LLM provider can be
            added behind the same permission and read-only data boundary.
          </div>
        </div>
      </div>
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
