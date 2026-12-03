import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Archive, PauseCircle, PlayCircle, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { notificationPreferencesSchema } from '@/lib/validation';
import { addDaysToDate, formatDate, formatDateTime, gymToday } from '@/lib/dates';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  DataTable,
  DateInput,
  Dialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  Select,
  StatusChip,
  Switch,
  Textarea,
  Timeline,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { MemberDetail, MemberNote, MemberNoteCategory, NotificationOutboxItem } from '@/types/domain';

/* ------------------------------------------------------------------ */
/* Notifications & preferences                                         */
/* ------------------------------------------------------------------ */

type PrefValues = z.infer<typeof notificationPreferencesSchema>;
const pauseSchema = z.object({
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').refine((v) => v >= gymToday(), 'Choose today or a later date'),
  reason: z.string().trim().min(5, 'Enter a reason (at least 5 characters)').max(300),
});
type PauseValues = z.infer<typeof pauseSchema>;

export function NotificationsTab({ member }: { member: MemberDetail }) {
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ['member-preferences', member.id], queryFn: () => api.notifications.preferences(member.id) });
  const outbox = useQuery({
    queryKey: ['notifications', { member_id: member.id, page_size: 20 }],
    queryFn: () => api.notifications.list({ member_id: member.id, page_size: 20 }),
  });
  const [pauseOpen, setPauseOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);

  const { register, handleSubmit, reset, formState: { isDirty } } = useForm<PrefValues>({ resolver: zodResolver(notificationPreferencesSchema) });
  useEffect(() => {
    if (prefs.data) {
      const { whatsapp_enabled, email_enabled, payment_reminders, service_updates, rejoining_marketing } = prefs.data;
      reset({ whatsapp_enabled, email_enabled, payment_reminders, service_updates, rejoining_marketing });
    }
  }, [prefs.data, reset]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['member-preferences', member.id] });
    void qc.invalidateQueries({ queryKey: ['member', member.id] });
  };
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: PrefValues) => api.notifications.savePreferences(member.id, v),
    onSuccess: () => {
      refresh();
      toast.success('Communication preferences saved', { description: 'The change is kept in the consent history.' });
    },
    onError: (e) => toast.error('Couldn’t save preferences', { description: userMessageForError(e) }),
  });
  const pause = useMutation({
    meta: { silentError: true },
    mutationFn: (v: PauseValues) => api.notifications.pauseMember(member.id, v.until, v.reason),
    onSuccess: () => {
      refresh();
      toast.success('Reminders paused');
      setPauseOpen(false);
    },
  });
  const pauseForm = useForm<PauseValues>({ resolver: zodResolver(pauseSchema), defaultValues: { until: addDaysToDate(gymToday(), 7), reason: '' } });

  const outboxColumns: DataTableColumn<NotificationOutboxItem>[] = [
    { id: 'when', header: 'Scheduled', sortable: true, sortValue: (n) => n.scheduled_at, cell: (n) => <span className="tabular whitespace-nowrap">{formatDateTime(n.scheduled_at)}</span> },
    { id: 'category', header: 'Message', cell: (n) => n.category.replace(/_/g, ' ') },
    { id: 'channel', header: 'Channel', cell: (n) => <Chip tone="info">{n.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</Chip> },
    { id: 'status', header: 'Status', cell: (n) => <span className="flex flex-col items-start gap-1"><StatusChip status={n.status} kind="reminder" />{n.last_error && <span className="max-w-[16rem] truncate text-xs text-muted" title={n.last_error}>{n.last_error}</span>}</span> },
  ];

  const paused = prefs.data?.paused_until && prefs.data.paused_until >= gymToday();

  return (
    <div className="space-y-4">
      <Card as="section" aria-labelledby="prefs-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="prefs-title" className="font-display text-lg font-semibold">Communication preferences</h2>
            <p className="text-sm text-muted">Change only on the member’s instruction. Every change is recorded.</p>
          </div>
          {prefs.data &&
            (paused ? (
              <Button size="sm" variant="secondary" leftIcon={<PlayCircle aria-hidden className="size-4" />} onClick={() => setResumeOpen(true)}>Resume reminders</Button>
            ) : (
              <Button size="sm" variant="secondary" leftIcon={<PauseCircle aria-hidden className="size-4" />} onClick={() => setPauseOpen(true)}>Pause reminders</Button>
            ))}
        </div>
        {prefs.isPending ? (
          <LoadingState label="Loading preferences" />
        ) : prefs.isError ? (
          <ErrorState compact error={prefs.error} onRetry={() => void prefs.refetch()} />
        ) : (
          <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="mt-3">
            {paused && (
              <Notice tone="warn" className="mb-3" title={`Reminders paused until ${formatDate(prefs.data.paused_until)}`}>
                {prefs.data.pause_reason}
              </Notice>
            )}
            <div className="grid gap-x-6 sm:grid-cols-2">
              <Switch label="WhatsApp" {...register('whatsapp_enabled')} />
              <Switch label="Email" disabled={!member.email} description={member.email ? undefined : 'No email address on file'} {...register('email_enabled')} />
              <Switch label="Service updates and receipts" {...register('service_updates')} />
              <Switch label="Payment and expiry reminders" {...register('payment_reminders')} />
              <Switch label="Rejoining offers" {...register('rejoining_marketing')} />
            </div>
            <div className="mt-3 flex justify-end">
              <Button type="submit" disabled={!isDirty} loading={save.isPending} loadingText="Saving…">Save preferences</Button>
            </div>
          </form>
        )}
      </Card>

      <section aria-labelledby="outbox-title">
        <h2 id="outbox-title" className="mb-2 font-display text-lg font-semibold">Recent messages</h2>
        <DataTable caption="Recent messages" columns={outboxColumns} rows={outbox.data?.rows} getRowId={(n) => n.id} loading={outbox.isPending} error={outbox.error} onRetry={() => void outbox.refetch()} defaultSort={{ id: 'when', direction: 'desc' }} emptyTitle="No messages sent yet" dense />
      </section>

      <Dialog
        open={pauseOpen}
        onOpenChange={setPauseOpen}
        dismissible={!pause.isPending}
        title="Pause reminders"
        description="Automated reminders stop until the date you choose. Receipts and essential service messages still send."
        footer={
          <>
            <Button variant="secondary" onClick={() => setPauseOpen(false)} disabled={pause.isPending}>Cancel</Button>
            <Button type="submit" form="pause-form" loading={pause.isPending} loadingText="Saving…">Pause reminders</Button>
          </>
        }
      >
        <form id="pause-form" noValidate onSubmit={pauseForm.handleSubmit((v) => pause.mutate(v))} className="space-y-4 pb-2">
          <DateInput label="Pause until" required min={gymToday()} {...pauseForm.register('until')} error={pauseForm.formState.errors.until?.message} />
          <Textarea label="Reason" required rows={2} {...pauseForm.register('reason')} error={pauseForm.formState.errors.reason?.message} />
          {pause.isError && <Notice tone="danger">{userMessageForError(pause.error)}</Notice>}
        </form>
      </Dialog>

      <ConfirmDialog
        open={resumeOpen}
        onOpenChange={setResumeOpen}
        title="Resume reminders now?"
        confirmLabel="Resume"
        requireReason={false}
        onConfirm={async () => {
          try {
            await api.notifications.resumeMember(member.id);
            refresh();
            toast.success('Reminders resumed');
          } catch (e) {
            toast.error('Couldn’t resume reminders', { description: userMessageForError(e) });
            throw e;
          }
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Notes (operational only)                                            */
/* ------------------------------------------------------------------ */

const NOTE_CATEGORIES: Array<{ value: MemberNoteCategory; label: string }> = [
  { value: 'general', label: 'General' },
  { value: 'front_desk', label: 'Front desk' },
  { value: 'follow_up', label: 'Follow-up' },
  { value: 'locker', label: 'Locker' },
  { value: 'other', label: 'Other' },
];
const noteSchema = z.object({
  category: z.enum(['general', 'front_desk', 'follow_up', 'locker', 'other']),
  body: z.string().trim().min(3, 'Write a short note').max(1000),
});
type NoteValues = z.infer<typeof noteSchema>;

export function NotesTab({ member }: { member: MemberDetail }) {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<MemberNote | null>(null);
  const notes = useQuery({ queryKey: ['member-notes', member.id, showArchived], queryFn: () => api.members.notes(member.id, showArchived) });
  const { register, handleSubmit, reset, formState: { errors } } = useForm<NoteValues>({ resolver: zodResolver(noteSchema), defaultValues: { category: 'general', body: '' } });
  const add = useMutation({
    meta: { silentError: true },
    mutationFn: (v: NoteValues) => api.members.addNote(member.id, v.body, v.category),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['member-notes', member.id] });
      reset({ category: 'general', body: '' });
      toast.success('Note added');
    },
  });

  return (
    <div className="space-y-4">
      <Card as="section" aria-labelledby="add-note">
        <h2 id="add-note" className="font-display text-base font-semibold">Add a note</h2>
        <p className="text-sm text-muted">Notes are visible to staff. Never record health or payment details here.</p>
        <form noValidate onSubmit={handleSubmit((v) => add.mutate(v))} className="mt-3 grid gap-3 sm:grid-cols-[12rem_1fr]">
          <Select label="Category" options={NOTE_CATEGORIES} {...register('category')} />
          <Textarea label="Note" required rows={2} {...register('body')} error={errors.body?.message} />
          {add.isError && <Notice tone="danger" className="sm:col-span-2">{userMessageForError(add.error)}</Notice>}
          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" size="sm" leftIcon={<Plus aria-hidden className="size-4" />} loading={add.isPending} loadingText="Saving…">Add note</Button>
          </div>
        </form>
      </Card>

      <div className="flex justify-end">
        <Switch label="Show archived notes" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
      </div>

      {notes.isPending ? (
        <LoadingState label="Loading notes" />
      ) : notes.isError ? (
        <ErrorState error={notes.error} onRetry={() => void notes.refetch()} />
      ) : notes.data.length === 0 ? (
        <EmptyState title="No notes yet" />
      ) : (
        <Card>
          <Timeline
            label="Member notes"
            items={notes.data.map((n) => ({
              id: n.id,
              title: <span className={n.archived_at ? 'text-muted line-through' : ''}>{NOTE_CATEGORIES.find((c) => c.value === n.category)?.label ?? n.category}</span>,
              time: `${formatDateTime(n.created_at)} · ${n.created_by_name ?? 'Unknown'}`,
              description: (
                <>
                  <p className="whitespace-pre-wrap text-fg">{n.body}</p>
                  {n.archived_at && <p className="mt-1 text-xs">Archived {formatDate(n.archived_at)}{n.archive_reason ? ` · ${n.archive_reason}` : ''}</p>}
                </>
              ),
              trailing: !n.archived_at && <Button size="sm" variant="ghost" leftIcon={<Archive aria-hidden className="size-4" />} onClick={() => setArchiveTarget(n)}>Archive</Button>,
            }))}
          />
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(archiveTarget)}
        onOpenChange={(o) => !o && setArchiveTarget(null)}
        title="Archive this note?"
        description="Archived notes stay in the record and can be shown with the toggle."
        confirmLabel="Archive"
        requireReason
        minReasonLength={3}
        onConfirm={async (reason) => {
          try {
            await api.members.archiveNote(archiveTarget!.id, reason);
            void qc.invalidateQueries({ queryKey: ['member-notes', member.id] });
            toast.success('Note archived');
          } catch (e) {
            toast.error('Couldn’t archive the note', { description: userMessageForError(e) });
            throw e;
          }
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity / audit                                                    */
/* ------------------------------------------------------------------ */

export function ActivityTab({ member }: { member: MemberDetail }) {
  const [page, setPage] = useState(1);
  const audit = useQuery({
    queryKey: ['audit', { entity_type: 'member', entity_id: member.id, page }],
    queryFn: () => api.settings.audit({ entity_type: 'member', entity_id: member.id, page, page_size: 20 }),
  });
  return (
    <div className="space-y-4">
      {member.tasks.length > 0 && (
        <Card as="section" aria-labelledby="tasks-title">
          <h2 id="tasks-title" className="font-display text-base font-semibold">Follow-ups</h2>
          <ul className="mt-2 divide-y divide-line text-sm">
            {member.tasks.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2">
                <span>{t.title}<span className="block text-xs tabular text-muted">Due {formatDate(t.due_date)}{t.assignee_name ? ` · ${t.assignee_name}` : ''}</span></span>
                <StatusChip status={t.status} kind="task" />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card as="section" aria-labelledby="audit-title">
        <h2 id="audit-title" className="font-display text-base font-semibold">Audit trail</h2>
        {audit.isPending ? (
          <LoadingState label="Loading activity" />
        ) : audit.isError ? (
          <ErrorState compact error={audit.error} onRetry={() => void audit.refetch()} />
        ) : audit.data.rows.length === 0 ? (
          <EmptyState compact title="No recorded activity yet" />
        ) : (
          <>
            <Timeline
              className="mt-3"
              label="Audit trail"
              items={audit.data.rows.map((log) => ({
                id: log.id,
                title: log.action.replace(/[._]/g, ' '),
                time: `${formatDateTime(log.created_at)} · ${log.actor_name ?? 'System'}`,
                description: log.reason ?? undefined,
              }))}
            />
            {audit.data.total > 20 && (
              <div className="mt-3 flex justify-between">
                <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
                <Button size="sm" variant="ghost" disabled={page * 20 >= audit.data.total} onClick={() => setPage((p) => p + 1)}>Older</Button>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
