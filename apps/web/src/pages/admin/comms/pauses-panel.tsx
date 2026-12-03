import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { PauseCircle, PlayCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { addDaysToDate, formatDate, gymToday } from '@/lib/dates';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import {
  Button,
  Card,
  ConfirmDialog,
  DateInput,
  Dialog,
  EmptyState,
  ErrorState,
  ListItem,
  LoadingState,
  Notice,
  SearchInput,
  Textarea,
  toast,
} from '@/components/ui';
import type { MemberListItem } from '@/types/domain';
import { outboxQueryKey } from './outbox-panel';

const pausesAuditKey = ['notification-pauses-audit'] as const;
const prefsKey = (id: string) => ['notification-preferences', id] as const;

interface PausedEntry {
  member_id: string;
  name: string;
  code: string;
  until: string;
  reason: string | null;
}

/**
 * Per-member reminder pauses. There is no "list paused members" API yet (requested in REQUESTS.md), so the list is
 * built from recent `notification.member_paused` audit entries and confirmed against each member's current preferences.
 */
export function PausesPanel() {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const today = gymToday();
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search.trim(), 300);
  const [pausing, setPausing] = useState<MemberListItem | null>(null);
  const [resuming, setResuming] = useState<PausedEntry | null>(null);

  const audit = useQuery({
    queryKey: pausesAuditKey,
    queryFn: () => api.settings.audit({ action: 'notification.member_paused', page_size: 100 }),
  });
  const directory = useQuery({
    queryKey: ['members', 'directory-for-pauses'],
    queryFn: () => api.members.list({ status: 'all', page_size: 500 }),
    staleTime: 5 * 60_000,
  });
  const memberIds = useMemo(() => [...new Set((audit.data?.rows ?? []).map((r) => r.entity_id).filter((id): id is string => Boolean(id)))].slice(0, 40), [audit.data]);
  const prefs = useQueries({
    queries: memberIds.map((id) => ({ queryKey: prefsKey(id), queryFn: () => api.notifications.preferences(id) })),
  });

  const prefsLoading = prefs.some((p) => p.isPending);
  const paused: PausedEntry[] = prefs
    .map((p) => p.data)
    .filter((p): p is NonNullable<typeof p> => Boolean(p?.paused_until && p.paused_until >= today))
    .map((p) => {
      const m = directory.data?.rows.find((r) => r.id === p.member_id);
      return { member_id: p.member_id, name: m?.full_name ?? 'Member', code: m?.member_code ?? '', until: p.paused_until!, reason: p.pause_reason };
    });

  const results = useQuery({
    queryKey: ['members', 'pause-search', debounced],
    queryFn: () => api.members.list({ search: debounced, page_size: 8 }),
    enabled: debounced.length >= 2,
  });

  const resume = useMutation({
    mutationFn: (memberId: string) => api.notifications.resumeMember(memberId),
    meta: { silentError: true },
    onSuccess: (_d, memberId) => {
      toast.success('Reminders resumed');
      void qc.invalidateQueries({ queryKey: prefsKey(memberId) });
      void qc.invalidateQueries({ queryKey: pausesAuditKey });
    },
  });

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card as="section">
        <h2 className="font-display text-lg font-bold text-fg">Paused members</h2>
        <p className="mb-3 text-sm text-muted">Members whose fee and expiry reminders are paused. Scheduled reminders were cancelled when the pause was set.</p>
        {audit.isPending || (memberIds.length > 0 && prefsLoading) ? (
          <LoadingState label="Loading paused members" />
        ) : audit.isError ? (
          <ErrorState compact error={audit.error} onRetry={() => void audit.refetch()} retrying={audit.isRefetching} />
        ) : paused.length === 0 ? (
          <EmptyState compact icon={<PauseCircle />} title="No members are paused" description="Search for a member to pause their reminders." />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {paused.map((p) => (
              <li key={p.member_id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-fg">{p.name} <span className="tabular text-xs text-muted">{p.code}</span></p>
                  <p className="text-xs text-muted">Until <span className="tabular">{formatDate(p.until)}</span>{p.reason ? ` · ${p.reason}` : ''}</p>
                </div>
                <Button size="sm" variant="secondary" disabled={!online} onClick={() => setResuming(p)} leftIcon={<PlayCircle aria-hidden className="size-4" />}>Resume</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card as="section">
        <h2 className="font-display text-lg font-bold text-fg">Pause a member’s reminders</h2>
        <p className="mb-3 text-sm text-muted">For example, while a payment is being sorted out in person, or the member has asked for a break.</p>
        <SearchInput value={search} onChange={setSearch} label="Find member" placeholder="Name, mobile or member ID" />
        <div className="mt-3">
          {debounced.length < 2 ? (
            <p className="text-sm text-muted">Type at least 2 characters.</p>
          ) : results.isPending ? (
            <LoadingState label="Searching members" />
          ) : results.isError ? (
            <ErrorState compact error={results.error} onRetry={() => void results.refetch()} />
          ) : results.data.rows.length === 0 ? (
            <EmptyState compact title="No members found" />
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {results.data.rows.map((m) => (
                <li key={m.id}>
                  <ListItem title={m.full_name} subtitle={<span className="tabular">{m.member_code} · {m.phone}</span>} hideChevron
                    trailing={<Button size="sm" variant="ghost" disabled={!online} onClick={() => setPausing(m)} leftIcon={<PauseCircle aria-hidden className="size-4" />}>Pause</Button>} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <PauseDialog member={pausing} onClose={() => setPausing(null)} onDone={(id) => {
        void qc.invalidateQueries({ queryKey: prefsKey(id) });
        void qc.invalidateQueries({ queryKey: pausesAuditKey });
        void qc.invalidateQueries({ queryKey: outboxQueryKey });
      }} />

      <ConfirmDialog
        open={Boolean(resuming)}
        onOpenChange={(open) => { if (!open) setResuming(null); }}
        title="Resume reminders?"
        description={resuming ? `Reminders for ${resuming.name} will be scheduled again from the next scheduler run.` : undefined}
        confirmLabel="Resume reminders"
        requireReason={false}
        loading={resume.isPending}
        onConfirm={async () => {
          if (!resuming) return;
          try { await resume.mutateAsync(resuming.member_id); } catch (error) {
            toast.error('Couldn’t resume reminders', { description: userMessageForError(error) });
            throw error;
          }
        }}
      />
    </div>
  );
}

const pauseSchema = z.object({
  until: z.string().min(1, 'Choose an end date'),
  reason: z.string().trim().min(5, 'Add a short reason (at least 5 characters)').max(300, 'Keep the reason under 300 characters'),
});
type PauseForm = z.infer<typeof pauseSchema>;

function PauseDialog({ member, onClose, onDone }: { member: MemberListItem | null; onClose: () => void; onDone: (id: string) => void }) {
  const today = gymToday();
  const online = useOnlineStatus();
  const schema = pauseSchema.refine((v) => v.until >= today, { message: 'The end date must be today or later', path: ['until'] });
  const { register, handleSubmit, reset, formState: { errors } } = useForm<PauseForm>({ resolver: zodResolver(schema), defaultValues: { until: addDaysToDate(today, 14), reason: '' } });
  const pause = useMutation({
    mutationFn: (v: PauseForm) => api.notifications.pauseMember(member!.id, v.until, v.reason),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success('Reminders paused', { description: member?.full_name });
      onDone(member!.id);
      reset();
      onClose();
    },
  });
  return (
    <Dialog open={Boolean(member)} onOpenChange={(open) => { if (!open) onClose(); }} dismissible={!pause.isPending}
      title="Pause reminders" description={member ? `${member.full_name} (${member.member_code})` : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={pause.isPending}>Cancel</Button>
        <Button type="submit" form="pause-form" loading={pause.isPending} loadingText="Pausing…" disabled={!online}>Pause reminders</Button>
      </>}>
      <form id="pause-form" noValidate className="space-y-4" onSubmit={handleSubmit((v) => pause.mutate(v))}>
        <DateInput label="Pause until" required min={today} {...register('until')} error={errors.until?.message} />
        <Textarea label="Reason" required rows={3} hint="Saved to the audit log. Do not include health details." {...register('reason')} error={errors.reason?.message} />
        <Notice tone="info">Scheduled fee and expiry reminders for this member will be cancelled. Payment receipts are still sent.</Notice>
        {pause.isError && <Notice tone="danger">{userMessageForError(pause.error)}</Notice>}
      </form>
    </Dialog>
  );
}
