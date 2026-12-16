'use client';

import { useCallback, useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { toast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/api';
import type { AiSettingsResponse } from '@/lib/types';
import { AssistantSettings } from '@/components/assistant/assistant-settings';

export function AiSettingsCard() {
  const [data, setData] = useState<AiSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('AI settings need internet.');
      setLoading(false);
      return;
    }
    try {
      const view = await apiRequest<AiSettingsResponse>('/ai/settings');
      setData(view);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load AI settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <span className="rounded-xl bg-brand-50 p-2 text-brand-600"><Sparkles size={16} /></span>
          <div>
            <CardTitle>AI providers</CardTitle>
            <p className="mt-0.5 text-[10px] text-muted">Manage Grok and other LLM providers (keys encrypted on server).</p>
          </div>
        </div>
        <Badge variant={data?.usage.budgetExceeded ? 'danger' : 'success'}>
          {data?.usage.budgetExceeded ? 'Budget reached' : 'Ready'}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && <p className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">{error}</p>}
        <AssistantSettings view={data} loading={loading} onUpdated={(v)=>{ setData(v); toast.success('AI settings saved'); }} showAssistantPrefs={false} />
      </CardContent>
    </Card>
  );
}
