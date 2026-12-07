import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarPlus, History, LifeBuoy, PauseCircle, RefreshCcw, Snowflake } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { T, useT } from '@/lib/i18n';
import {
  Card,
  EmptyState,
  ErrorState,
  Notice,
  PageHeader,
  ProgressBar,
  Skeleton,
  StatusChip,
  Timeline,
  buttonStyles,
  cn,
} from '@/components/ui';
import { GradientButton, SectionLink, SectionTitle } from '@/components/member-ui';
import type { Membership } from '@/types/domain';
import { MembershipHero } from './MembershipHero';
import { BuyMembershipCta } from './upi/BuyCta';
import { RenewalRequestSheet, RequestList, hasOpenRenewal } from './requests';
import { memberKeys, useMemberRequests, usePortalSummary } from './shared';

export default function MemberMembership() {
  const t = useT();
  const summary = usePortalSummary();
  const history = useQuery({ queryKey: memberKeys.memberships, queryFn: () => api.memberPortal.membershipHistory() });
  const requests = useMemberRequests();
  const [renewOpen, setRenewOpen] = useState(false);

  const header = <PageHeader title={t('member.membership.title')} description={t('member.membership.description')} />;

  if (summary.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label={t('member.membership.loading')} className="space-y-4">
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
        <ErrorState error={summary.error} title={t('member.home.loadError')} onRetry={() => void summary.refetch()} retrying={summary.isRefetching} />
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
          <Notice tone="positive" icon={<RefreshCcw />} title={t('member.membership.renewalReceived')} className="sm:col-span-2">
            {t('member.membership.renewalReceivedHint')}
          </Notice>
        ) : (
          <GradientButton onClick={() => setRenewOpen(true)}>
            <RefreshCcw aria-hidden /> {t('member.membership.requestRenewal')}
          </GradientButton>
        )}
        <Link to="/member/support" className={cn(buttonStyles({ variant: 'secondary', size: 'lg', fullWidth: true }), 'rounded-full border-white/10', openRenewal && 'sm:col-span-2')}>
          <LifeBuoy aria-hidden className="size-5" /> {t('member.membership.contactGym')}
        </Link>
      </div>

      <section aria-labelledby="renewal-history">
        <SectionTitle id="renewal-history">{t('member.membership.renewalHistory')}</SectionTitle>
        <Card className="rounded-[28px] border-white/5">
          {history.isPending ? (
            <div className="space-y-3" role="status" aria-label={t('member.membership.loadingHistory')}>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : history.isError ? (
            <ErrorState compact error={history.error} onRetry={() => void history.refetch()} retrying={history.isRefetching} />
          ) : past.length === 0 ? (
            <EmptyState compact icon={<History />} title={t('member.membership.noHistory')} description={t('member.membership.noHistoryHint')} />
          ) : (
            <Timeline
              label={t('member.membership.renewalHistory')}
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
                    {m.outstanding_minor > 0 && <span className="block text-xs text-warn-fg tabular">{t('member.membership.amountDue', { amount: formatINR(m.outstanding_minor) })}</span>}
                  </span>
                ),
              }))}
            />
          )}
        </Card>
      </section>

      <section aria-labelledby="my-requests">
        <SectionTitle id="my-requests" action={<SectionLink to="/member/support">{t('member.membership.support')}</SectionLink>}>{t('member.membership.yourRequests')}</SectionTitle>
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
              <p className="text-muted">{t('member.hero.currentPlan')}</p>
              <p className="font-display text-lg font-semibold">{current.plan_name}</p>
              <p className="text-muted"><T k="member.membership.endsOn" values={{ date: <span className="tabular text-fg">{formatDate(current.end_date)}</span> }} /></p>
            </div>
          ) : undefined
        }
      />
    </div>
  );
}

function Exceptions({ membership: m }: { membership: Membership }) {
  const t = useT();
  const notes: React.ReactNode[] = [];
  if (m.freeze_start && m.freeze_end) {
    notes.push(
      <Notice key="freeze" tone="info" icon={<Snowflake />} title={t('member.membership.freezeTitle')}>
        <T k="member.membership.freezeBody" values={{ from: <span className="tabular">{formatDate(m.freeze_start)}</span>, to: <span className="tabular">{formatDate(m.freeze_end)}</span> }} />
      </Notice>,
    );
  }
  if (m.extension_days > 0) {
    notes.push(
      <Notice key="ext" tone="positive" icon={<CalendarPlus />} title={t('member.membership.extensionTitle')}>
        {t('member.membership.extensionBody', { count: m.extension_days })}
      </Notice>,
    );
  }
  if (m.effective_status === 'on_hold') {
    notes.push(
      <Notice key="hold" tone="warn" icon={<PauseCircle />} title={t('member.membership.onHoldTitle')}>
        {t('member.membership.onHoldBody')}
      </Notice>,
    );
  }
  if (notes.length === 0) return null;
  return <div className="space-y-3">{notes}</div>;
}

function FeeCard({ membership: m, nextDue }: { membership: Membership; nextDue: string | null }) {
  const t = useT();
  const rows: Array<{ label: string; value: React.ReactNode; strong?: boolean }> = [
    { label: t('member.membership.planFee'), value: formatINR(m.price_minor) },
  ];
  if (m.discount_minor > 0) rows.push({ label: t('member.membership.discount'), value: <span className="text-positive-fg">− {formatINR(m.discount_minor)}</span> });
  if (m.tax_minor > 0) rows.push({ label: t('member.membership.tax'), value: formatINR(m.tax_minor) });
  rows.push({ label: t('member.membership.total'), value: formatINR(m.total_minor), strong: true });

  return (
    <section aria-labelledby="fees" className="rounded-[28px] border border-white/5 bg-surface p-5">
      <h2 id="fees" className="font-display text-[1.25rem] font-medium leading-tight">{t('member.membership.fees')}</h2>
      <dl className="mt-3 divide-y divide-line">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between py-2.5 text-sm">
            <dt className={r.strong ? 'font-semibold text-fg' : 'text-muted'}>{r.label}</dt>
            <dd className={cn('tabular', r.strong ? 'font-display text-2xl font-semibold' : 'text-fg')}>{r.value}</dd>
          </div>
        ))}
      </dl>
      <ProgressBar
        className="mt-4"
        value={m.paid_minor}
        max={Math.max(1, m.total_minor)}
        tone={m.outstanding_minor > 0 ? 'accent' : 'positive'}
        label={t('member.membership.amountPaid')}
        showLabel
        valueText={t('member.membership.paidOf', { paid: formatINR(m.paid_minor), total: formatINR(m.total_minor) })}
      />
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-[20px] border border-white/5 bg-surface-raised px-4 py-3">
          <p className="text-xs text-muted">{t('member.membership.balance')}</p>
          <p className={cn('mt-1 font-display text-2xl font-semibold leading-none tabular', m.outstanding_minor > 0 ? 'text-warn-fg' : 'text-positive-fg')}>{formatINR(m.outstanding_minor)}</p>
        </div>
        <div className="rounded-[20px] border border-white/5 bg-surface-raised px-4 py-3">
          <p className="text-xs text-muted">{t('member.membership.nextDue')}</p>
          <p className="mt-1 font-display text-2xl font-semibold leading-none tabular">{m.outstanding_minor > 0 ? formatDate(nextDue ?? m.due_date) : '—'}</p>
        </div>
      </div>
      {m.grace_days > 0 && <p className="mt-3 text-xs text-muted">{t('member.membership.grace', { count: m.grace_days })}</p>}
    </section>
  );
}
