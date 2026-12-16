'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { apiRequest } from '@/lib/api';

interface HealthCheck {
  key: string;
  label: string;
  count: number;
  severity: 'critical' | 'warning' | 'info';
  ok: boolean;
  detail?: string;
}

interface HealthResponse {
  generatedAt: string;
  ok: boolean;
  criticalCount: number;
  warningCount: number;
  checks: HealthCheck[];
}

export function DataHealthCard() {
  const [data, setData] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (active) {
          setError('Connect to the internet to run the financial health check.');
          setLoading(false);
        }
        return;
      }
      try {
        const res = await apiRequest<HealthResponse>('/reports/health');
        if (active) setData(res);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not load health check');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <Card className="mt-4">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Data health check</CardTitle>
          {data && (
            <Badge variant={data.ok ? 'success' : 'danger'}>
              {data.ok ? 'Records consistent' : `${data.criticalCount} critical issue(s)`}
            </Badge>
          )}
        </div>
        <Badge variant="default">Owner verification</Badge>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted">
            <Loader2 size={14} className="animate-spin" /> Checking stock, batches and financial totals…
          </div>
        ) : error ? (
          <p className="rounded-xl bg-cream px-3 py-2 text-[11px] text-muted">{error}</p>
        ) : data ? (
          <div className="space-y-1.5">
            {data.checks.map((check) => (
              <div
                key={check.key}
                className={`flex items-start justify-between gap-3 rounded-xl border px-3 py-2 ${
                  check.ok
                    ? 'border-line bg-white'
                    : check.severity === 'critical'
                      ? 'border-[#f0cdd5] bg-[#fbecef]'
                      : 'border-[#f2dfb5] bg-[#fdf3dd]'
                }`}
              >
                <div className="flex min-w-0 items-start gap-2">
                  {check.ok ? (
                    <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-moss" />
                  ) : (
                    <AlertTriangle
                      size={14}
                      className={`mt-0.5 shrink-0 ${
                        check.severity === 'critical' ? 'text-berry' : 'text-[#9a7020]'
                      }`}
                    />
                  )}
                  <div>
                    <p className="text-[11px] font-semibold text-ink">{check.label}</p>
                    {check.detail && !check.ok && (
                      <p className="text-[10px] text-muted">{check.detail}</p>
                    )}
                  </div>
                </div>
                <span className="numeric shrink-0 text-[11px] font-bold text-ink">{check.count}</span>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
