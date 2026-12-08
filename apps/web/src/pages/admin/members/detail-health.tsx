import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Eye, Flag, HeartPulse, Lock } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { canViewHealth } from '@/lib/permissions';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { displayPhone } from '@/lib/phone';
import { hasKey, translateIn, useLanguage, useT } from '@/lib/i18n';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  DescriptionList,
  Dialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  PermissionDenied,
  Select,
  toast,
} from '@/components/ui';
import type { HealthDeclaration, MemberDetail } from '@/types/domain';
import { HealthStep, type HealthStepValues } from './registration-health';

/**
 * Restricted health tab. Rendered only when the tab is opened, and only fetches when the user holds the
 * health-access permission; the backend logs every access (health.list). Health data never appears elsewhere.
 */
export function HealthTab({ member }: { member: MemberDetail }) {
  const t = useT();
  const { user } = useAuth();
  // `health_restricted` is the server's answer for this viewer; it wins over the client-side permission check.
  const allowed = canViewHealth(user?.role, user?.permissions) && !member.health_restricted;
  const [revealed, setRevealed] = useState(false);

  if (!allowed) {
    return <PermissionDenied title={t('adminMembers.health.restrictedTitle')} description={t('adminMembers.health.restrictedDescription')} />;
  }

  if (!revealed) {
    return (
      <Card className="flex flex-col items-center gap-3 py-10 text-center">
        <Lock aria-hidden className="size-8 text-muted" />
        <p className="font-display text-base font-semibold">{t('adminMembers.health.title')}</p>
        <p className="max-w-md text-sm text-muted">{t('adminMembers.health.logNotice')}</p>
        <Button leftIcon={<Eye aria-hidden className="size-4" />} onClick={() => setRevealed(true)}>{t('adminMembers.health.view')}</Button>
      </Card>
    );
  }
  return <HealthContent member={member} />;
}

const FIELDS = [
  { key: 'injuries', labelKey: 'adminMembers.health.fields.injuries' },
  { key: 'physical_limitations', labelKey: 'adminMembers.health.fields.physical_limitations' },
  { key: 'allergies', labelKey: 'adminMembers.health.fields.allergies' },
  { key: 'ongoing_conditions', labelKey: 'adminMembers.health.fields.ongoing_conditions' },
  { key: 'medical_clearance_note', labelKey: 'adminMembers.health.fields.medical_clearance_note' },
] as const satisfies ReadonlyArray<{ key: keyof HealthDeclaration; labelKey: string }>;

/** Access-log action label (keys follow the API values); unknown kinds show the raw value. */
function accessKindLabel(language: ReturnType<typeof useLanguage>, kind: string): string {
  const key = `adminMembers.health.accessKind.${kind}`;
  return hasKey(key) ? translateIn(language, key) : kind;
}

function HealthContent({ member }: { member: MemberDetail }) {
  const t = useT();
  const language = useLanguage();
  const qc = useQueryClient();
  const { user } = useAuth();
  const isOwner = user?.role === 'admin';
  const [flagOpen, setFlagOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const refreshHealth = () => {
    void qc.invalidateQueries({ queryKey: ['health', member.id] });
    void qc.invalidateQueries({ queryKey: ['health-access-log', member.id] });
  };
  const versions = useQuery({ queryKey: ['health', member.id], queryFn: () => api.health.list(member.id), staleTime: 0, gcTime: 0 });
  const log = useQuery({ queryKey: ['health-access-log', member.id], queryFn: () => api.health.accessLog(member.id), enabled: versions.isSuccess });
  const [selected, setSelected] = useState<string>('');
  const [editing, setEditing] = useState(false);

  const submit = useMutation({
    meta: { silentError: true },
    mutationFn: async (v: HealthStepValues) => {
      const { escalate, escalate_reason, ...input } = v;
      const saved = await api.health.submit(member.id, { ...input, privacy_acknowledged: true });
      if (escalate) {
        await api.health.flagForReview(saved.id, escalate_reason?.trim() || 'Flagged for owner review when this version was recorded');
      }
      return saved;
    },
    onSuccess: (d) => {
      refreshHealth();
      setSelected(d.id);
      toast.success(t('adminMembers.health.versionSaved', { version: d.version }));
      setEditing(false);
    },
  });

  if (versions.isPending) return <LoadingState variant="detail" label={t('adminMembers.health.loading')} />;
  if (versions.isError) {
    if ((versions.error as { code?: string }).code === 'FORBIDDEN') return <PermissionDenied />;
    return <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />;
  }
  const list = versions.data;
  const current = list.find((d) => d.id === selected) ?? list.find((d) => d.is_current) ?? list[0];

  return (
    <div className="space-y-4">
      <Notice tone="info" icon={<Lock />}>{t('adminMembers.health.restrictedNotice')}</Notice>

      {!current ? (
        <EmptyState icon={<HeartPulse />} title={t('adminMembers.health.emptyTitle')} description={t('adminMembers.health.emptyDescription')} action={<Button onClick={() => setEditing(true)}>{t('adminMembers.health.record')}</Button>} />
      ) : (
        <Card as="section" aria-labelledby="hd-title">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="hd-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.health.versionTitle', { version: current.version })}</h2>
              <p className="text-sm tabular text-muted">{t('adminMembers.health.submitted', { date: formatDateTime(current.submitted_at), version: current.acknowledgement_version })}</p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {current.is_current ? <Chip tone="positive">{t('adminMembers.health.current')}</Chip> : <Chip>{t('adminMembers.health.previous')}</Chip>}
              {list.length > 1 && (
                <Select aria-label={t('adminMembers.health.versionLabel')} value={current.id} onChange={(e) => setSelected(e.target.value)} options={list.map((d) => ({ value: d.id, label: t(d.is_current ? 'adminMembers.health.versionOptionCurrent' : 'adminMembers.health.versionOption', { version: d.version }) }))} className="w-48" />
              )}
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{t('adminMembers.health.recordNew')}</Button>
            </div>
          </div>
          <ReviewStatus declaration={current} isOwner={isOwner} onFlag={() => setFlagOpen(true)} onMarkReviewed={() => setReviewOpen(true)} />
          <DescriptionList
            className="mt-4"
            columns={2}
            items={[
              ...FIELDS.map((f) => ({ label: t(f.labelKey), value: (current[f.key] as string | null) || <span className="text-muted">{t('adminMembers.health.nothingDeclared')}</span> })),
              { label: t('adminMembers.health.emergencyContact'), value: <span className="tabular">{current.emergency_contact_name} · {displayPhone(current.emergency_contact_phone)}</span> },
            ]}
          />
        </Card>
      )}

      <Card as="section" aria-labelledby="hd-log">
        <h2 id="hd-log" className="font-display text-base font-semibold">{t('adminMembers.health.accessLog')}</h2>
        <p className="text-sm text-muted">{t('adminMembers.health.accessLogDescription')}</p>
        {log.isPending ? (
          <LoadingState label={t('adminMembers.health.loadingLog')} />
        ) : log.isError ? (
          <ErrorState compact error={log.error} onRetry={() => void log.refetch()} />
        ) : log.data.length === 0 ? (
          <p className="mt-2 text-sm text-muted">{t('adminMembers.health.noViews')}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line text-sm">
            {log.data.slice(0, 20).map((entry) => (
              <li key={entry.id} className="flex justify-between gap-3 py-2">
                <span>
                  {entry.accessed_by_name ?? t('adminMembers.health.unknownUser')}
                  {entry.actor_role && <span className="text-muted"> ({entry.actor_role === 'admin' ? t('adminMembers.health.roleAdmin') : entry.actor_role === 'staff' ? t('adminMembers.health.roleStaff') : t('adminMembers.health.roleMember')})</span>}
                  <span className="text-muted"> · {accessKindLabel(language, entry.access_kind)}</span>
                </span>
                <span className="tabular text-muted">{formatDateTime(entry.accessed_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={flagOpen}
        onOpenChange={setFlagOpen}
        title={t('adminMembers.health.flagTitle')}
        description={t('adminMembers.health.flagDescription')}
        confirmLabel={t('adminMembers.health.flagConfirm')}
        requireReason
        reasonLabel={t('adminMembers.health.flagReason')}
        reasonPlaceholder={t('adminMembers.health.flagPlaceholder')}
        onConfirm={async (reason) => {
          try {
            await api.health.flagForReview(current!.id, reason);
            refreshHealth();
            toast.success(t('adminMembers.health.flagged'));
          } catch (e) {
            toast.error(t('adminMembers.health.flagFailed'), { description: userMessageForError(e) });
            throw e;
          }
        }}
      />

      <ConfirmDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        title={t('adminMembers.health.reviewTitle')}
        description={t('adminMembers.health.reviewDescription')}
        confirmLabel={t('adminMembers.health.markReviewed')}
        requireReason
        minReasonLength={0}
        reasonLabel={t('adminMembers.health.reviewNote')}
        reasonPlaceholder={t('adminMembers.health.reviewPlaceholder')}
        onConfirm={async (note) => {
          try {
            await api.health.markReviewed(current!.id, note || undefined);
            refreshHealth();
            toast.success(t('adminMembers.health.reviewed'));
          } catch (e) {
            toast.error(t('adminMembers.health.reviewFailed'), { description: userMessageForError(e) });
            throw e;
          }
        }}
      />

      <Dialog open={editing} onOpenChange={(o) => !submit.isPending && setEditing(o)} size="lg" title={t('adminMembers.health.recordTitle')} description={t('adminMembers.health.recordDescription')} dismissible={!submit.isPending}>
        <div className="pb-4">
          <HealthStep
            canEnter
            emergency={{ name: member.emergency_contact_name, phone: member.emergency_contact_phone }}
            onSubmit={(v) => submit.mutate(v)}
            onSkip={() => setEditing(false)}
            saving={submit.isPending}
            error={submit.isError ? <Notice tone="danger">{userMessageForError(submit.error)}</Notice> : null}
          />
        </div>
      </Dialog>
    </div>
  );
}

function ReviewStatus({
  declaration: d,
  isOwner,
  onFlag,
  onMarkReviewed,
}: {
  declaration: HealthDeclaration;
  isOwner: boolean;
  onFlag: () => void;
  onMarkReviewed: () => void;
}) {
  const t = useT();
  const pending = Boolean(d.requires_owner_review) && !d.reviewed_at;
  if (pending) {
    return (
      <Notice
        tone="warn"
        icon={<Flag />}
        className="mt-4"
        title={t('adminMembers.health.needsReview')}
        action={isOwner && d.is_current ? <Button size="sm" variant="secondary" leftIcon={<CheckCircle2 aria-hidden className="size-4" />} onClick={onMarkReviewed}>{t('adminMembers.health.markReviewed')}</Button> : undefined}
      >
        <span className="block">{d.flag_reason || t('adminMembers.health.autoFlagged')}</span>
        {d.flagged_at && <span className="block text-xs tabular text-muted">{t('adminMembers.health.flaggedOn', { date: formatDateTime(d.flagged_at) })}</span>}
        {!isOwner && <span className="block text-xs text-muted">{t('adminMembers.health.ownerOnly')}</span>}
      </Notice>
    );
  }
  if (d.reviewed_at) {
    return (
      <Notice tone="positive" icon={<CheckCircle2 />} className="mt-4" title={t('adminMembers.health.reviewedByOwner')}>
        <span className="block text-xs tabular text-muted">{d.reviewed_by_name ?? t('adminMembers.health.owner')} · {formatDateTime(d.reviewed_at)}</span>
        {d.review_note && <span className="mt-1 block">{d.review_note}</span>}
        {d.is_current && <Button size="sm" variant="ghost" className="mt-2" leftIcon={<Flag aria-hidden className="size-4" />} onClick={onFlag}>{t('adminMembers.health.flagAgain')}</Button>}
      </Notice>
    );
  }
  if (!d.is_current) return null;
  return (
    <div className="mt-4 flex justify-end">
      <Button size="sm" variant="ghost" leftIcon={<Flag aria-hidden className="size-4" />} onClick={onFlag}>{t('adminMembers.health.flagForReview')}</Button>
    </div>
  );
}
