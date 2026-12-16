'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Bell, MessageCircle, RefreshCw } from 'lucide-react';
import { useAuthStore } from '@/store/auth-store';
import { useMonitoringAlerts } from '@/lib/use-alerts';
import { openWhatsApp } from '@/lib/whatsapp';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

export function NotificationBell() {
  const user = useAuthStore((state) => state.user);
  const business = useAuthStore((state) => state.business);
  const [open, setOpen] = useState(false);
  const { data, loading, error, refresh } = useMonitoringAlerts();

  if (!user || user.role !== 'owner') return null;

  const alerts = data?.alerts ?? [];
  const count = alerts.filter((alert) => alert.severity !== 'info').length;

  const sendWhatsAppSummary = () => {
    const phone = business?.alertWhatsappNumber ?? business?.phone;
    if (!phone) {
      toast.error('Add an alert WhatsApp number in Settings first');
      return;
    }
    const lines = alerts
      .slice(0, 8)
      .map((alert) => `• [${alert.severity.toUpperCase()}] ${alert.title}: ${alert.message}`);
    const message = `Habari, business alerts for ${business?.name ?? 'the shop'}:\n\n${lines.join('\n')}`;
    const opened = openWhatsApp(phone, message);
    if (!opened) {
      toast.error('The alert WhatsApp number is not valid');
      return;
    }
    toast.info('WhatsApp opened', 'Send the message in WhatsApp. Delivery is not tracked.');
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="relative rounded-full border border-line bg-white p-2 text-muted transition hover:text-brand-600"
        aria-label="Business alerts"
        aria-expanded={open}
      >
        <Bell size={16} />
        {count > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-berry px-1 text-[9px] font-bold text-white">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {open && (
        <>
          <button
            type="button"
            aria-label="Close alerts"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="fixed right-3 top-16 z-50 w-80 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border border-line bg-paper shadow-2xl sm:right-6">
            <div className="flex items-center justify-between border-b border-line px-3.5 py-3">
              <div>
                <p className="text-xs font-semibold text-ink">Business alerts</p>
                <p className="text-[10px] text-muted">
                  {data
                    ? `${data.counts.critical} critical · ${data.counts.warning} warning`
                    : 'Automatic monitoring'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void refresh()}
                className="rounded-lg p-1.5 text-muted transition hover:bg-cream hover:text-ink"
                aria-label="Refresh alerts"
                disabled={loading}
              >
                <RefreshCw size={14} className={cn(loading && 'animate-spin')} />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-2">
              {error ? (
                <p className="rounded-xl bg-cream px-3 py-2 text-[11px] text-muted">{error}</p>
              ) : alerts.length === 0 ? (
                <p className="rounded-xl bg-cream px-3 py-3 text-[11px] text-muted">
                  {loading ? 'Checking business records…' : 'No alerts right now. Everything looks healthy.'}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {alerts.slice(0, 20).map((alert) => (
                    <Link
                      key={alert.id}
                      href={alert.actionHref ?? '/dashboard'}
                      onClick={() => setOpen(false)}
                      className={cn(
                        'block rounded-xl border px-3 py-2 transition hover:bg-cream/60',
                        alert.severity === 'critical'
                          ? 'border-[#f0cdd5] bg-[#fbecef]'
                          : alert.severity === 'warning'
                            ? 'border-[#f2dfb5] bg-[#fdf3dd]'
                            : 'border-line bg-white'
                      )}
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          size={13}
                          className={cn(
                            'mt-0.5 shrink-0',
                            alert.severity === 'critical'
                              ? 'text-berry'
                              : alert.severity === 'warning'
                                ? 'text-[#9a7020]'
                                : 'text-muted'
                          )}
                        />
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold text-ink">{alert.title}</p>
                          <p className="mt-0.5 text-[10px] leading-relaxed text-muted">
                            {alert.message}
                          </p>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
            <div className="border-t border-line p-2.5">
              <button
                type="button"
                onClick={sendWhatsAppSummary}
                disabled={alerts.length === 0}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#eef4ec] px-3 py-2 text-[11px] font-semibold text-moss transition hover:bg-[#e3ede0] disabled:opacity-50"
              >
                <MessageCircle size={14} /> Send summary on WhatsApp
              </button>
              <p className="mt-1.5 text-center text-[9px] text-muted">
                Opens WhatsApp. The ERP does not send automatically or track delivery.
              </p>
            </div>
          </div>
        </>
      )}
    </>
  );
}
