import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarPlus, History, LifeBuoy, PauseCircle, RefreshCcw, Snowflake } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Notice,
  PageHeader,
  ProgressBar,
  SectionHeader,
  Skeleton,
  StatusChip,
  Timeline,
  buttonStyles,
  cn,
} from '@/components/ui';
import type { Membership } from '@/types/domain';
import { MembershipHero } from './MembershipHero';
import { BuyMembershipCta } from './upi/BuyCta';
import { RenewalRequestSheet, RequestList, hasOpenRenewal } from './requests';
import { memberKeys, useMemberRequests, usePortalSummary } from './shared';

export default function MemberMembership() {
  const summary = usePortalSummary();
  const history = useQuery({ queryKey: memberKeys.memberships, queryFn: () => api.memberPortal.membershipHistory() });
  const requests = useMemberRequests();
  const [renewOpen, setRenewOpen] = useState(false);

  const header = <PageHeader title="Membership" description="Your plan, dates, fees and renewals" />;

  if (summary.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label="Loading membership" className="space-y-4">
          <Skeleton className="h-64 rounded-[28px]" />
          <Skeleton className="h-48 rounded-[28px]" />
        </div>
      </>
    );
  }
  if (summary.isError) {
    return (
      <>
        {header}
        <ErrorState error={summary.error} title="We couldn’t load your membership" onRetry={() => void summary.refetch()} retrying={summary.isRefetching} />
      </>
    );
  }

  const current = summary.data.membership;
  const openRenewal = hasOpenRenewal(requests.data);
  const past = (history.data ?? []).filter((m) => m.id !== current?.id);

  return (
    <div className="space-y-6">
      {header}
      {/* lg+: plan, exceptions and fees on the left; renewal actions, history and requests on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6">
      <MembershipHero membership={current} daysRemaining={summary.data.days_remaining} compact />

      {current && <Exceptions membership={current} />}

      {current && <FeeCard membership={current} nextDue={summary.data.next_due_date} />}
      </div>
      <div className="min-w-0 space-y-6">

      <BuyMembershipCta hasMembership={Boolean(current)} />

      {/* Actions: one primary */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {openRenewal ? (
          <Notice tone="positive" icon={<RefreshCcw />} title="Renewal request received" className="sm:col-span-2">
            We’re working on it. The gym will contact you to confirm your plan and payment.
          </Notice>
        ) : (
          <Button size="lg" fullWidth leftIcon={<RefreshCcw aria-hidden className="size-5" />} onClick={() => setRenewOpen(true)}>
            Request renewal
          </Button>
        )}
        <Link to="/member/support" className={cn(buttonStyles({ variant: 'secondary', size: 'lg', fullWidth: true }), openRenewal && 'sm:col-span-2')}>
          <LifeBuoy aria-hidden className="size-5" /> Contact the gym
        </Link>
      </div>

      <section aria-labelledby="renewal-history">
        <SectionHeader title={<span id="renewal-history">Renewal history</span>} />
        <Card className="rounded-[28px] border-white/5">
          {history.isPending ? (
            <div className="space-y-3" role="status" aria-label="Loading history">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : history.isError ? (
            <ErrorState compact error={history.error} onRetry={() => void history.refetch()} retrying={history.isRefetching} />
          ) : past.length === 0 ? (
            <EmptyState compact icon={<History />} title="No earlier memberships" description="Previous plans and renewals will be listed here." />
          ) : (
            <Timeline
              label="Renewal history"
              items={past.map((m) => ({
                id: m.id,
                title: m.plan_name,
                time: <span className="tabular">{formatDate(m.start_date)} – {formatDate(m.end_date)}</span>,
                description: <StatusChip status={m.effective_status} kind="membership" />,
                tone: m.renewed_from_id ? 'accent' : 'default',
                icon: <CalendarPlus />,
                trailing: (
                  <span className="block text-right">
                    <span className="block font-display font-semibold tabular">{formatINR(m.total_minor)}</span>
                    {m.outstanding_minor > 0 && <span className="block text-xs text-warn-fg tabular">{formatINR(m.outstanding_minor)} due</span>}
                  </span>
                ),
              }))}
            />
          )}
        </Card>
      </section>

      <section aria-labelledby="my-requests">
        <SectionHeader title={<span id="my-requests">Your requests</span>} to="/member/support" toLabel="Support" />
        <Card padding="none" className="overflow-hidden rounded-[28px] border-white/5">
          <RequestList limit={4} />
        </Card>
      </section>
      </div>
      </div>

      <RenewalRequestSheet
        open={renewOpen}
        onOpenChange={setRenewOpen}
        context={
          current ? (
            <div className="rounded-2xl bg-surface-sunken p-4 text-sm">
              <p className="text-muted">Current plan</p>
              <p className="font-display text-lg font-semibold">{current.plan_name}</p>
              <p className="text-muted">Ends <span className="tabular text-fg">{formatDate(current.end_date)}</span></p>
            </div>
          ) : undefined
        }
      />
    </div>
  );
}

function Exceptions({ membership: m }: { membership: Membership }) {
  const notes: React.ReactNode[] = [];
  if (m.freeze_start && m.freeze_end) {
    notes.push(
      <Notice key="freeze" tone="info" icon={<Snowflake />} title="Membership freeze">
        Frozen from <span className="tabular">{formatDate(m.freeze_start)}</span> to <span className="tabular">{formatDate(m.freeze_end)}</span>. Your end date has been moved to match.
      </Notice>,
    );
  }
  if (m.extension_days > 0) {
    notes.push(
      <Notice key="ext" tone="positive" icon={<CalendarPlus />} title="Extension approved">
        The gym added <span className="tabular">{m.extension_days}</span> {m.extension_days === 1 ? 'day' : 'days'} to your membership.
      </Notice>,
    );
  }
  if (m.effective_status === 'on_hold') {
    notes.push(
      <Notice key="hold" tone="warn" icon={<PauseCircle />} title="On hold">
        Your membership is on hold. Please speak to the gym if you have questions.
      </Notice>,
    );
  }
  if (notes.length === 0) return null;
  return <div className="space-y-3">{notes}</div>;
}

function FeeCard({ membership: m, nextDue }: { membership: Membership; nextDue: string | null }) {
  const rows: Array<{ label: string; value: React.ReactNode; strong?: boolean }> = [
    { label: 'Plan fee', value: formatINR(m.price_minor) },
  ];
  if (m.discount_minor > 0) rows.push({ label: 'Discount', value: <span className="text-positive-fg">− {formatINR(m.discount_minor)}</span> });
  if (m.tax_minor > 0) rows.push({ label: 'Tax', value: formatINR(m.tax_minor) });
  rows.push({ label: 'Total', value: formatINR(m.total_minor), strong: true });

  return (
    <section aria-labelledby="fees" className="rounded-[28px] border border-white/5 bg-surface p-5">
      <h2 id="fees" className="font-display text-lg font-semibold">Fees</h2>
      <dl className="mt-3 divide-y divide-line">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between py-2.5 text-sm">
            <dt className={r.strong ? 'font-semibold text-fg' : 'text-muted'}>{r.label}</dt>
            <dd className={cn('tabular', r.strong ? 'font-display text-lg font-bold' : 'text-fg')}>{r.value}</dd>
          </div>
        ))}
      </dl>
      <ProgressBar
        className="mt-4"
        value={m.paid_minor}
        max={Math.max(1, m.total_minor)}
        tone={m.outstanding_minor > 0 ? 'accent' : 'positive'}
        label="Amount paid"
        showLabel
        valueText={`${formatINR(m.paid_minor)} of ${formatINR(m.total_minor)}`}
      />
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <p className="text-xs text-muted">Balance</p>
          <p className={cn('font-display text-xl font-bold tabular', m.outstanding_minor > 0 ? 'text-warn-fg' : 'text-positive-fg')}>{formatINR(m.outstanding_minor)}</p>
        </div>
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <p className="text-xs text-muted">Next due</p>
          <p className="font-display text-xl font-bold tabular">{m.outstanding_minor > 0 ? formatDate(nextDue ?? m.due_date) : '—'}</p>
        </div>
      </div>
      {m.grace_days > 0 && <p className="mt-3 text-xs text-muted">A grace period of {m.grace_days} days applies after the end date.</p>}
    </section>
  );
}
