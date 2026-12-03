import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Eye, Flag, HeartPulse, Lock } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { canViewHealth } from '@/lib/permissions';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { displayPhone } from '@/lib/phone';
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
  const { user } = useAuth();
  // `health_restricted` is the server's answer for this viewer; it wins over the client-side permission check.
  const allowed = canViewHealth(user?.role, user?.permissions) && !member.health_restricted;
  const [revealed, setRevealed] = useState(false);

  if (!allowed) {
    return <PermissionDenied title="Health information is restricted" description="Only the owner and specifically authorised staff can view health declarations." />;
  }

  if (!revealed) {
    return (
      <Card className="flex flex-col items-center gap-3 py-10 text-center">
        <Lock aria-hidden className="size-8 text-muted" />
        <p className="font-display text-base font-semibold">Health declaration</p>
        <p className="max-w-md text-sm text-muted">Viewing this information is recorded in the access log with your name and the time. Open it only when needed for the member’s safety.</p>
        <Button leftIcon={<Eye aria-hidden className="size-4" />} onClick={() => setRevealed(true)}>View health declaration</Button>
      </Card>
    );
  }
  return <HealthContent member={member} />;
}

const FIELDS: Array<{ key: keyof HealthDeclaration; label: string }> = [
  { key: 'injuries', label: 'Injuries' },
  { key: 'physical_limitations', label: 'Physical limitations' },
  { key: 'allergies', label: 'Allergies' },
  { key: 'ongoing_conditions', label: 'Ongoing conditions' },
  { key: 'medical_clearance_note', label: 'Medical clearance note' },
];

const ACCESS_KIND_LABEL: Record<string, string> = {
  profile_view: 'viewed the declaration',
  history_view: 'viewed version history',
  export: 'exported',
};

function HealthContent({ member }: { member: MemberDetail }) {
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
      toast.success(`Declaration version ${d.version} saved`);
      setEditing(false);
    },
  });

  if (versions.isPending) return <LoadingState variant="detail" label="Loading health declaration" />;
  if (versions.isError) {
    if ((versions.error as { code?: string }).code === 'FORBIDDEN') return <PermissionDenied />;
    return <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />;
  }
  const list = versions.data;
  const current = list.find((d) => d.id === selected) ?? list.find((d) => d.is_current) ?? list[0];

  return (
    <div className="space-y-4">
      <Notice tone="info" icon={<Lock />}>Restricted information. Do not copy it to notes, messages or invoices. The gym does not give medical advice.</Notice>

      {!current ? (
        <EmptyState icon={<HeartPulse />} title="No health declaration yet" description="The member can complete it from the member app, or you can record it with them now." action={<Button onClick={() => setEditing(true)}>Record declaration</Button>} />
      ) : (
        <Card as="section" aria-labelledby="hd-title">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="hd-title" className="font-display text-lg font-semibold">Declaration version {current.version}</h2>
              <p className="text-sm tabular text-muted">Submitted {formatDateTime(current.submitted_at)} · acknowledgement {current.acknowledgement_version}</p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {current.is_current ? <Chip tone="positive">Current</Chip> : <Chip>Previous version</Chip>}
              {list.length > 1 && (
                <Select aria-label="Version" value={current.id} onChange={(e) => setSelected(e.target.value)} options={list.map((d) => ({ value: d.id, label: `Version ${d.version}${d.is_current ? ' (current)' : ''}` }))} className="w-48" />
              )}
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>Record new version</Button>
            </div>
          </div>
          <ReviewStatus declaration={current} isOwner={isOwner} onFlag={() => setFlagOpen(true)} onMarkReviewed={() => setReviewOpen(true)} />
          <DescriptionList
            className="mt-4"
            columns={2}
            items={[
              ...FIELDS.map((f) => ({ label: f.label, value: (current[f.key] as string | null) || <span className="text-muted">Nothing declared</span> })),
              { label: 'Emergency contact', value: <span className="tabular">{current.emergency_contact_name} · {displayPhone(current.emergency_contact_phone)}</span> },
            ]}
          />
        </Card>
      )}

      <Card as="section" aria-labelledby="hd-log">
        <h2 id="hd-log" className="font-display text-base font-semibold">Access log</h2>
        <p className="text-sm text-muted">Everyone who opened this member’s health information, newest first.</p>
        {log.isPending ? (
          <LoadingState label="Loading access log" />
        ) : log.isError ? (
          <ErrorState compact error={log.error} onRetry={() => void log.refetch()} />
        ) : log.data.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No recorded views yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line text-sm">
            {log.data.slice(0, 20).map((entry) => (
              <li key={entry.id} className="flex justify-between gap-3 py-2">
                <span>
                  {entry.accessed_by_name ?? 'Unknown user'}
                  {entry.actor_role && <span className="text-muted"> ({entry.actor_role === 'admin' ? 'Owner/admin' : entry.actor_role === 'staff' ? 'Staff' : 'Member'})</span>}
                  <span className="text-muted"> · {ACCESS_KIND_LABEL[entry.access_kind] ?? entry.access_kind}</span>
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
        title="Flag for owner review?"
        description="The owner will see this declaration in the review list. The reason stays inside the restricted health record."
        confirmLabel="Flag for review"
        requireReason
        reasonLabel="What needs reviewing?"
        reasonPlaceholder="For example, unclear answer about a recent injury"
        onConfirm={async (reason) => {
          try {
            await api.health.flagForReview(current!.id, reason);
            refreshHealth();
            toast.success('Flagged for owner review');
          } catch (e) {
            toast.error('Couldn’t flag the declaration', { description: userMessageForError(e) });
            throw e;
          }
        }}
      />

      <ConfirmDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        title="Mark as reviewed?"
        description="Confirms the owner has reviewed this declaration. Do not record medical advice in the note."
        confirmLabel="Mark reviewed"
        requireReason
        minReasonLength={0}
        reasonLabel="Review note (optional)"
        reasonPlaceholder="For example, spoke with the member; cleared to start with the trainer"
        onConfirm={async (note) => {
          try {
            await api.health.markReviewed(current!.id, note || undefined);
            refreshHealth();
            toast.success('Declaration marked as reviewed');
          } catch (e) {
            toast.error('Couldn’t mark it as reviewed', { description: userMessageForError(e) });
            throw e;
          }
        }}
      />

      <Dialog open={editing} onOpenChange={(o) => !submit.isPending && setEditing(o)} size="lg" title="Record health declaration" description="Saving creates a new version; earlier versions are kept." dismissible={!submit.isPending}>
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
  const pending = Boolean(d.requires_owner_review) && !d.reviewed_at;
  if (pending) {
    return (
      <Notice
        tone="warn"
        icon={<Flag />}
        className="mt-4"
        title="Needs owner review"
        action={isOwner && d.is_current ? <Button size="sm" variant="secondary" leftIcon={<CheckCircle2 aria-hidden className="size-4" />} onClick={onMarkReviewed}>Mark reviewed</Button> : undefined}
      >
        <span className="block">{d.flag_reason || 'Flagged automatically because something was disclosed.'}</span>
        {d.flagged_at && <span className="block text-xs tabular text-muted">Flagged {formatDateTime(d.flagged_at)}</span>}
        {!isOwner && <span className="block text-xs text-muted">Only the owner can mark it as reviewed.</span>}
      </Notice>
    );
  }
  if (d.reviewed_at) {
    return (
      <Notice tone="positive" icon={<CheckCircle2 />} className="mt-4" title="Reviewed by the owner">
        <span className="block text-xs tabular text-muted">{d.reviewed_by_name ?? 'Owner'} · {formatDateTime(d.reviewed_at)}</span>
        {d.review_note && <span className="mt-1 block">{d.review_note}</span>}
        {d.is_current && <Button size="sm" variant="ghost" className="mt-2" leftIcon={<Flag aria-hidden className="size-4" />} onClick={onFlag}>Flag again</Button>}
      </Notice>
    );
  }
  if (!d.is_current) return null;
  return (
    <div className="mt-4 flex justify-end">
      <Button size="sm" variant="ghost" leftIcon={<Flag aria-hidden className="size-4" />} onClick={onFlag}>Flag for owner review</Button>
    </div>
  );
}
