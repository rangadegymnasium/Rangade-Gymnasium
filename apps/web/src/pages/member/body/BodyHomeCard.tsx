import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Scale } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate } from '@/lib/dates';
import { bmiCategory } from '@/lib/bmi';
import { useT } from '@/lib/i18n';
import { BmiCategoryChip, bmiCategoryLabel, bodyKeys, formatKg } from './body-ui';

/** Member Home: latest BMI at a glance (or a prompt to record it). Hidden while loading or on error. */
export function BodyHomeCard() {
  const t = useT();
  const latest = useQuery({ queryKey: bodyKeys.latest(), queryFn: () => api.body.latest() });
  if (latest.isPending || latest.isError) return null;
  const row = latest.data;
  return (
    <Link
      to="/member/body"
      aria-label={row ? t('member.body.homeAria', { bmi: row.bmi.toFixed(1), category: bmiCategoryLabel(bmiCategory(row.bmi), t) }) : t('member.body.checkBmi')}
      className="focus-ring flex items-center gap-4 rounded-[28px] border border-white/5 bg-surface p-5 transition-colors hover:bg-surface-raised"
    >
      <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand/15 text-brand"><Scale className="size-6" /></span>
      {row ? (
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-display text-lg font-semibold">BMI <span className="tabular">{row.bmi.toFixed(1)}</span></span>
            <BmiCategoryChip bmi={row.bmi} />
          </span>
          <span className="block text-sm text-muted">
            <span className="tabular">{formatKg(row.weight_kg)}</span> · <span className="tabular">{formatDate(row.measured_on)}</span>
          </span>
        </span>
      ) : (
        <span className="min-w-0 flex-1">
          <span className="block font-display text-lg font-semibold">{t('member.body.checkBmi')}</span>
          <span className="block text-sm text-muted">{t('member.body.checkBmiHint')}</span>
        </span>
      )}
      <ArrowRight aria-hidden className="size-5 shrink-0 text-muted" />
    </Link>
  );
}
