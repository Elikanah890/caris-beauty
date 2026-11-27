'use client';

import Link from 'next/link';
import { ArrowLeft, LockKeyhole, Sparkles } from 'lucide-react';
import { PageHeader } from '@/components/ui/misc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PermissionGate } from '@/components/permission-gate';
import { t } from '@/lib/strings';

const PLANNED = [
  'Sales and profit summaries in plain language',
  'Best-selling and slow-moving product insights',
  'Low-stock and restock recommendations',
  'Outstanding customer debt analysis',
  'WhatsApp promotion drafts',
  'Natural-language questions about the shop'
];

function AssistantContent() {
  return (
    <div>
      <PageHeader
        eyebrow="AI"
        title={t.nav.assistant}
        subtitle="A smarter way to understand your shop — currently in development."
      />

      <div className="mx-auto max-w-3xl">
        <Card className="overflow-hidden">
          <div className="bg-gradient-to-br from-brand-50 via-white to-cream px-6 py-10 text-center sm:px-10">
            <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-500 text-white shadow-[0_18px_40px_-20px_rgba(249,115,22,.9)]">
              <Sparkles size={30} />
            </span>
            <Badge variant="warning" className="mt-5">
              Coming soon
            </Badge>
            <h2 className="mt-3 font-display text-3xl font-semibold text-ink">
              AI assistant is on the way
            </h2>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-muted">
              We are preparing a safe, read-only assistant that answers questions about your shop
              using approved reports only. It will never change sales, stock, prices or debts.
            </p>
          </div>

          <CardContent className="space-y-5 p-6 sm:p-8">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand-700">
                Planned capabilities
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {PLANNED.map((item) => (
                  <div
                    key={item}
                    className="flex items-start gap-2 rounded-xl border border-line bg-white px-3 py-2.5 text-xs text-muted"
                  >
                    <Sparkles size={13} className="mt-0.5 shrink-0 text-brand-500" />
                    {item}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-[#f2dfb5] bg-[#fdf3dd] px-3 py-2.5 text-[11px] leading-relaxed text-[#8b681f]">
              <LockKeyhole size={14} className="mt-0.5 shrink-0" />
              Read-only by design. No generated SQL, no credentials and no automatic changes. Future
              AI features will respect the same role-based permissions as the rest of the ERP.
            </div>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Link href="/dashboard">
                <Button variant="outline" className="w-full sm:w-auto">
                  <ArrowLeft size={15} /> Back to dashboard
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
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
