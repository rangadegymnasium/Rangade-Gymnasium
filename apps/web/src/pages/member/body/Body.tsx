import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lock, Scale } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError } from '@/lib/api/errors';
import { useT } from '@/lib/i18n';
import { Card, EmptyState, ErrorState, PageHeader, PermissionDenied, SectionHeader, Skeleton } from '@/components/ui';
import type { BodyMeasurement } from '@/types/body';
import { BmiCutoffsNote, BmiDisclaimer, BmiSummary, BodyEntryForm, BodyHistory, BodyTrendChart, bodyKeys } from './body-ui';

/** Member page /member/body: record height/weight, see BMI (Asian-Indian cut-offs), trend and history. */
export default function MemberBody() {
  const t = useT();
  const list = useQuery({ queryKey: bodyKeys.list(), queryFn: () => api.body.list() });
  const [editing, setEditing] = useState<BodyMeasurement | null>(null);

  const header = <PageHeader title={t('member.body.title')} description={t('member.health.description')} />;

  if (list.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label={t('member.body.loading')} className="space-y-4">
          <Skeleton className="h-72 rounded-card" />
          <Skeleton className="h-64 rounded-card" />
        </div>
      </>
    );
  }
  if (list.isError) {
    return (
      <>
        {header}
        {isApiError(list.error) && list.error.code === 'FORBIDDEN' ? (
          <PermissionDenied description={t('member.body.forbidden')} />
        ) : (
          <ErrorState error={list.error} title={t('member.body.loadError')} onRetry={() => void list.refetch()} retrying={list.isRefetching} />
        )}
      </>
    );
  }

  const { entries, latest, last_height_cm } = list.data;
  return (
    <div className="space-y-6">
      {header}
      <div className="space-y-6 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-6 lg:space-y-0">
        <div className="min-w-0 space-y-6">
          {latest ? (
            <BmiSummary latest={latest} previous={entries[1] ?? null} variant="member" />
          ) : (
            <EmptyState
              icon={<Scale />}
              title={t('member.body.emptyTitle')}
              description={t('member.body.emptyHint')}
              className="rounded-card border border-dashed border-line"
            />
          )}
          <BodyTrendChart entries={entries} />
          <BmiCutoffsNote />
        </div>
        <div className="min-w-0 space-y-6">
          <section aria-labelledby="body-entry">
            <SectionHeader
              title={<span id="body-entry">{editing ? t('member.body.editEntry') : latest ? t('member.body.addToday') : t('member.body.firstEntry')}</span>}
              description={editing ? undefined : t('member.body.sameDateHint')}
            />
            <Card className="rounded-card border-white/[0.07]">
              <BodyEntryForm lastHeight={last_height_cm} editing={editing} onDone={editing ? () => setEditing(null) : undefined} />
            </Card>
          </section>
          {entries.length > 0 && (
            <section aria-labelledby="body-history">
              <SectionHeader title={<span id="body-history">{t('member.body.history')}</span>} />
              <BodyHistory entries={entries} onEdit={(e) => { setEditing(e); window.scrollTo?.({ top: 0, behavior: 'smooth' }); }} />
            </section>
          )}
          <p className="flex gap-2 text-xs text-muted">
            <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {t('member.body.privacy')}
          </p>
          <BmiDisclaimer />
        </div>
      </div>
    </div>
  );
}
