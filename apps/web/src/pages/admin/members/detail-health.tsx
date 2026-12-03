import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, HeartPulse, Lock } from 'lucide-react';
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
  const allowed = canViewHealth(user?.role, user?.permissions);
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

function HealthContent({ member }: { member: MemberDetail }) {
  const qc = useQueryClient();
  const versions = useQuery({ queryKey: ['health', member.id], queryFn: () => api.health.list(member.id), staleTime: 0, gcTime: 0 });
  const log = useQuery({ queryKey: ['health-access-log', member.id], queryFn: () => api.health.accessLog(member.id), enabled: versions.isSuccess });
  const [selected, setSelected] = useState<string>('');
  const [editing, setEditing] = useState(false);

  const submit = useMutation({
    meta: { silentError: true },
    mutationFn: async (v: HealthStepValues) => {
      const { escalate, ...input } = v;
      const saved = await api.health.submit(member.id, { ...input, privacy_acknowledged: true });
      if (escalate) {
        await api.tasks.create({
          member_id: member.id,
          task_type: 'general',
          title: 'Review health declaration before training',
          description: 'Flagged for owner review. Open the member’s restricted Health tab to review.',
          due_date: saved.submitted_at.slice(0, 10),
          priority: 'high',
        });
      }
      return saved;
    },
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['health', member.id] });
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
                <span>{entry.accessed_by_name ?? 'Unknown user'} <span className="text-muted">· {entry.access_kind.replace('_', ' ')}</span></span>
                <span className="tabular text-muted">{formatDateTime(entry.accessed_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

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
