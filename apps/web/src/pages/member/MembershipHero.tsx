import { Link } from 'react-router-dom';
import { ArrowRight, CalendarDays, Sparkles } from 'lucide-react';
import { daysBetween, formatDate } from '@/lib/dates';
import { useT } from '@/lib/i18n';
import { ProgressRing, StatusChip, buttonStyles, cn, daysRemainingTone } from '@/components/ui';
import type { Membership } from '@/types/domain';

/** Turbin-style membership hero card with a days-remaining ring (Home + Membership detail). */
export function MembershipHero({ membership, daysRemaining, compact }: { membership: Membership | null; daysRemaining: number | null; compact?: boolean }) {
  const t = useT();
  if (!membership) {
    return (
      <section aria-label={t('member.hero.label')} className="relative overflow-hidden rounded-[28px] border border-white/5 bg-surface p-6">
        <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 size-40 rounded-full bg-brand/10 blur-2xl" />
        <span aria-hidden className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-brand/15 text-brand"><Sparkles className="size-6" /></span>
        <p className="font-display text-2xl font-bold leading-tight">{t('member.hero.noneTitle')}</p>
        <p className="mt-1 text-sm text-muted">{t('member.hero.noneHint')}</p>
        <Link to="/member/support?type=renewal" className={cn(buttonStyles({ variant: 'primary' }), 'mt-5')}>
          {t('member.hero.requestPlan')} <ArrowRight aria-hidden className="size-4" />
        </Link>
      </section>
    );
  }

  const totalDays = Math.max(1, daysBetween(membership.start_date, membership.end_date) + 1);
  const left = daysRemaining ?? membership.days_remaining;
  const shown = left === null ? 0 : Math.max(0, left);
  const tone = membership.effective_status === 'frozen' || membership.effective_status === 'on_hold' ? 'info' : daysRemainingTone(left);

  return (
    <section aria-label={t('member.hero.label')} className="relative overflow-hidden rounded-[28px] border border-white/5 bg-surface p-5 sm:p-6">
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 size-48 rounded-full bg-mint/10 blur-3xl" />
      <div className="relative flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip status={membership.effective_status} kind="membership" />
          </div>
          <p className="mt-3 text-xs font-medium uppercase tracking-[0.12em] text-muted">{t('member.hero.currentPlan')}</p>
          <p className="mt-0.5 font-display text-[1.6rem] font-bold leading-tight tracking-tight">{membership.plan_name}</p>
          {!compact && (
            <Link to="/member/membership" className="focus-ring mt-2 inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-semibold text-info-fg">
              {t('member.hero.viewDetails')} <ArrowRight aria-hidden className="size-4" />
            </Link>
          )}
        </div>
        <ProgressRing
          value={shown}
          max={totalDays}
          size={compact ? 104 : 120}
          thickness={11}
          tone={tone}
          label={t('member.hero.ringLabel')}
          valueText={left === null ? t('member.hero.unknown') : left < 0 ? t('member.hero.endedAgo', { count: Math.abs(left) }) : t('member.hero.remainingOf', { shown, total: totalDays })}
        >
          <span className="font-display text-[2rem] font-bold leading-none tabular">{shown}</span>
          <span className="mt-0.5 text-[11px] font-medium text-muted">{t('member.hero.daysLeft', { count: shown })}</span>
        </ProgressRing>
      </div>
      <dl className="relative mt-5 grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <dt className="flex items-center gap-1.5 text-xs text-muted"><CalendarDays aria-hidden className="size-3.5" /> {t('member.hero.started')}</dt>
          <dd className="mt-0.5 font-display text-base font-semibold tabular">{formatDate(membership.start_date)}</dd>
        </div>
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <dt className="flex items-center gap-1.5 text-xs text-muted"><CalendarDays aria-hidden className="size-3.5" /> {left !== null && left < 0 ? t('member.hero.ended') : t('member.hero.ends')}</dt>
          <dd className="mt-0.5 font-display text-base font-semibold tabular">{formatDate(membership.end_date)}</dd>
        </div>
      </dl>
    </section>
  );
}
