import { useQuery } from '@tanstack/react-query';
import { Scale } from 'lucide-react';
import { api } from '@/lib/api/client';
import { bmiCategory, type BmiCategory } from '@/lib/bmi';
import { useT } from '@/lib/i18n';
import { MiniBars, StatCard } from '@/components/member-ui';
import { bmiCategoryLabel, bodyKeys, formatKg } from './body-ui';

const CATEGORY_INDEX: Record<BmiCategory, number> = { underweight: 0, normal: 1, overweight: 2, obese: 3 };

/** Member Home: latest BMI at a glance as a stat card (or a prompt to record it). Hidden while loading or on error. */
export function BodyHomeCard({ className }: { className?: string }) {
  const t = useT();
  const latest = useQuery({ queryKey: bodyKeys.latest(), queryFn: () => api.body.latest() });
  if (latest.isPending || latest.isError) return null;
  const row = latest.data;
  const icon = <Scale className="text-brand" />;
  if (!row) {
    return <StatCard to="/member/body" className={className} icon={icon} label={t('member.body.checkBmi')} unit={t('member.body.checkBmiHint')} />;
  }
  const category = bmiCategory(row.bmi);
  return (
    <StatCard
      to="/member/body"
      className={className}
      icon={icon}
      label="BMI"
      // Named by its visible text ("BMI 23.5, Overweight · 68 kg"); the comma is for screen readers only.
      value={<>{row.bmi.toFixed(1)}<span className="sr-only">,</span></>}
      unit={<>{bmiCategoryLabel(category, t)} · <span className="tabular">{formatKg(row.weight_kg)}</span></>}
      // Four bars = the four BMI bands, rising; the member's band is highlighted.
      viz={<MiniBars values={[2, 3, 4, 5]} highlight={CATEGORY_INDEX[category]} color="#F5C542" />}
    />
  );
}
