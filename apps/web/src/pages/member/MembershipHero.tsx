import { Link } from 'react-router-dom';
import { ArrowRight, CalendarDays, Sparkles } from 'lucide-react';
import { daysBetween, formatDate } from '@/lib/dates';
import { useT } from '@/lib/i18n';
import { ProgressRing, StatusChip, cn, daysRemainingTone } from '@/components/ui';
import type { Membership } from '@/types/domain';

/**
 * Membership hero in the reference style (Home + Membership detail): mint→peach gradient card with ink text, the plan
 * name large, and the days-remaining ring on a dark round well (yellow arc, white number) so the ring keeps its colour
 * contrast on the light gradient. Status chips sit on a dark pill for the same reason.
 */
export function MembershipHero({ membership, daysRemaining, compact }: { membership: Membership | null; daysRemaining: number | null; compact?: boolean }) {
  const t = useT();
  if (!membership) {
    return (
      <section aria-label={t('member.hero.label')} className="relative overflow-hidden rounded-[28px] bg-member-glow p-6 text-ink">
        <span aria-hidden className="mb-4 flex size-14 items-center justify-center rounded-full bg-[#1E1E1E]/90 text-glow-peach"><Sparkles className="size-6" /></span>
        <p className="font-display text-2xl font-bold leading-tight">{t('member.hero.noneTitle')}</p>
        <p className="mt-1 text-sm font-medium text-ink/80">{t('member.hero.noneHint')}</p>
        <Link
          to="/member/support?type=renewal"
          className="focus-ring mt-5 inline-flex min-h-12 items-center gap-2 rounded-full bg-[#1E1E1E] px-5 text-sm font-semibold text-white transition-colors hover:bg-black"
        >
          {t('member.hero.requestPlan')} <ArrowRight aria-hidden className="size-4" />
        </Link>
      </section>
    );
  }

  const totalDays = Math.max(1, daysBetween(membership.start_date, membership.end_date) + 1);
  const left = daysRemaining ?? membership.days_remaining;
  const shown = left === null ? 0 : Math.max(0, left);
  const tone = membership.effective_status === 'frozen' || membership.effective_status === 'on_hold' ? 'info' : daysRemainingTone(left);
  const ringSize = compact ? 104 : 116;

  return (
    <section aria-label={t('member.hero.label')} className="relative overflow-hidden rounded-[28px] bg-member-glow p-5 text-ink sm:p-6">
      <div className="relative flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          {/* Dark pill behind the chip: chip colours are tuned for dark surfaces. */}
          <span className="inline-flex rounded-full bg-[#1E1E1E] p-0.5">
            <StatusChip status={membership.effective_status} kind="membership" />
          </span>
          <p className="mt-3 text-xs font-semibold uppercase tracking-[0.12em] text-ink/75">{t('member.hero.currentPlan')}</p>
          <p className="mt-0.5 break-words font-display text-[1.6rem] font-bold leading-tight tracking-tight">{membership.plan_name}</p>
          {!compact && (
            <Link to="/member/membership" className="focus-ring mt-1 inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-semibold text-ink underline-offset-4 hover:underline">
              {t('member.hero.viewDetails')} <ArrowRight aria-hidden className="size-4" />
            </Link>
          )}
        </div>
        <div className="shrink-0 rounded-full bg-[#1E1E1E] p-1.5 text-white shadow-[0_8px_24px_rgba(0,0,0,0.18)]">
          <ProgressRing
            value={shown}
            max={totalDays}
            size={ringSize}
            thickness={10}
            tone={tone}
            label={t('member.hero.ringLabel')}
            valueText={left === null ? t('member.hero.unknown') : left < 0 ? t('member.hero.endedAgo', { count: Math.abs(left) }) : t('member.hero.remainingOf', { shown, total: totalDays })}
            className="[&_circle:first-child]:stroke-white/10"
          >
            <span className="font-display text-[2rem] font-bold leading-none text-white tabular">{shown}</span>
            <span className="mt-0.5 text-[11px] font-medium text-white/75">{t('member.hero.daysLeft', { count: shown })}</span>
          </ProgressRing>
        </div>
      </div>
      <dl className="relative mt-5 grid grid-cols-2 gap-3">
        <HeroDate label={t('member.hero.started')} value={formatDate(membership.start_date)} />
        <HeroDate label={left !== null && left < 0 ? t('member.hero.ended') : t('member.hero.ends')} value={formatDate(membership.end_date)} />
      </dl>
    </section>
  );
}

function HeroDate({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn('rounded-2xl bg-white/35 px-4 py-3', className)}>
      <dt className="flex items-center gap-1.5 text-xs font-medium text-ink/80"><CalendarDays aria-hidden className="size-3.5" /> {label}</dt>
      <dd className="mt-0.5 font-display text-base font-semibold tabular">{value}</dd>
    </div>
  );
}
