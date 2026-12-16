'use client';

import { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { formatDate, formatTanzaniaTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export function TanzaniaClock({
  showDate = false,
  className
}: {
  showDate?: boolean;
  className?: string;
}) {
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const time = now ? formatTanzaniaTime(now) : '--:--:--';
  const date = now
    ? formatDate(now, { weekday: 'long', day: 'numeric', month: 'long' })
    : '';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink shadow-sm',
        className
      )}
      title="Tanzania time (EAT, UTC+3)"
    >
      <Clock3 size={13} className="text-brand-600" />
      <span className="numeric tabular-nums">{time}</span>
      <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-muted">EAT</span>
      {showDate && date && (
        <span className="border-l border-line pl-1.5 text-[11px] font-medium text-muted">
          {date}
        </span>
      )}
    </span>
  );
}
