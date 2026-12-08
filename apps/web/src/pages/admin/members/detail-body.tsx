import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, Lock, Scale } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { canViewHealth } from '@/lib/permissions';
import { useT } from '@/lib/i18n';
import { Button, Card, EmptyState, ErrorState, LoadingState, PermissionDenied } from '@/components/ui';
import type { BodyMeasurement } from '@/types/body';
import type { MemberDetail } from '@/types/domain';
import { BmiCutoffsNote, BmiDisclaimer, BmiSummary, BodyEntryForm, BodyHistory, BodyTrendChart, bodyKeys } from '@/pages/member/body/body-ui';

/**
 * Restricted "Body" tab (BMI and measurements, SQL section 11.10). Same rule as the Health tab: only users
 * with the health-access permission, opened on purpose, and every view/entry is written to the access log.
 */
export function BodyTab({ member }: { member: MemberDetail }) {
  const t = useT();
  const { user } = useAuth();
  const allowed = canViewHealth(user?.role, user?.permissions) && !member.health_restricted;
  const [revealed, setRevealed] = useState(false);

  if (!allowed) {
    return <PermissionDenied title={t('adminMembers.body.restrictedTitle')} description={t('adminMembers.body.restrictedDescription')} />;
  }
  if (!revealed) {
    return (
      <Card className="flex flex-col items-center gap-3 py-10 text-center">
        <Lock aria-hidden className="size-8 text-muted" />
        <p className="font-display text-base font-semibold">{t('adminMembers.body.title')}</p>
        <p className="max-w-md text-sm text-muted">{t('adminMembers.body.logNotice')}</p>
        <Button leftIcon={<Eye aria-hidden className="size-4" />} onClick={() => setRevealed(true)}>{t('adminMembers.body.view')}</Button>
      </Card>
    );
  }
  return <BodyContent member={member} />;
}

function BodyContent({ member }: { member: MemberDetail }) {
  const t = useT();
  const list = useQuery({ queryKey: bodyKeys.list(member.id), queryFn: () => api.body.list(member.id), staleTime: 0, gcTime: 0 });
  const [editing, setEditing] = useState<BodyMeasurement | null>(null);

  if (list.isPending) return <LoadingState label={t('adminMembers.body.loading')} />;
  if (list.isError) {
    const code = (list.error as { code?: string }).code;
    if (code === 'FORBIDDEN') return <PermissionDenied title={t('adminMembers.body.restrictedTitle')} />;
    return <ErrorState title={t('adminMembers.body.loadFailed')} error={list.error} onRetry={() => void list.refetch()} retrying={list.isRefetching} />;
  }
  const { entries, latest, last_height_cm } = list.data;
  const firstName = member.full_name.split(' ')[0] ?? member.full_name;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
      <div className="min-w-0 space-y-4">
        {latest ? (
          <BmiSummary latest={latest} previous={entries[1] ?? null} />
        ) : (
          <EmptyState icon={<Scale />} title={t('adminMembers.body.emptyTitle')} description={t('adminMembers.body.emptyDescription', { name: firstName })} />
        )}
        <BodyTrendChart entries={entries} />
        {entries.length > 0 && <BodyHistory entries={entries} memberId={member.id} onEdit={setEditing} showRecorder />}
      </div>
      <div className="min-w-0 space-y-4">
        <Card as="section" aria-labelledby="body-admin-entry">
          <h2 id="body-admin-entry" className="mb-3 font-display text-[1.25rem] font-medium leading-tight">{editing ? t('adminMembers.body.editEntry') : t('adminMembers.body.recordMeasurement')}</h2>
          <BodyEntryForm memberId={member.id} lastHeight={last_height_cm} editing={editing} onDone={editing ? () => setEditing(null) : undefined} subject="member" />
        </Card>
        <BmiCutoffsNote />
        <BmiDisclaimer />
      </div>
    </div>
  );
}
