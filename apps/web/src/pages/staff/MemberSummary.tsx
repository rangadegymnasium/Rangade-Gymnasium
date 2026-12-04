import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, CalendarPlus, NotebookPen, Phone, ShieldAlert, ShieldCheck, StickyNote, UserX } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { daysUntil, formatDate, timeAgo } from '@/lib/dates';
import { useAuth } from '@/app/auth-context';
import {
  Avatar,
  Button,
  Card,
  Chip,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  PermissionDenied,
  ProgressRing,
  SectionHeader,
  Select,
  StatusChip,
  Textarea,
  daysRemainingTone,
  notify,
} from '@/components/ui';
import type { MemberNote, MemberNoteCategory, StaffMemberSummary } from '@/types/domain';
import { staffKeys } from './shared';
import { FollowUpDialog } from './FollowUpDialog';
import { useSingleFlight } from '@/hooks/useSingleFlight';

const NOTE_CATEGORY_LABEL: Record<MemberNoteCategory, string> = {
  general: 'General',
  front_desk: 'Front desk',
  follow_up: 'Follow-up',
  locker: 'Locker',
  other: 'Other',
};

/** Statuses that allow normal gym entry. Anything else follows the manual exception policy (SOP 9.2). */
const ACCESS_OK = new Set(['active', 'expiring_soon']);

export default function StaffMemberSummary() {
  const { id = '' } = useParams();
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const query = useQuery({
    queryKey: staffKeys.member(id),
    queryFn: () => api.members.staffSummary(id),
    enabled: Boolean(id),
    retry: (count, error) => !(isApiError(error) && ['FORBIDDEN', 'NOT_FOUND'].includes(error.code)) && count < 2,
  });

  const header = <PageHeader title="Member summary" backTo="/staff/members" backLabel="Members" />;

  if (query.isPending) {
    return (
      <div>
        {header}
        <LoadingState variant="detail" label="Loading member" />
      </div>
    );
  }
  if (query.isError) {
    const code = isApiError(query.error) ? query.error.code : undefined;
    return (
      <div>
        {header}
        {code === 'FORBIDDEN' ? (
          <PermissionDenied description="This member isn’t available to your account. Ask the gym owner if you need access." backTo="/staff/members" backLabel="Back to search" />
        ) : code === 'NOT_FOUND' ? (
          <EmptyState icon={<UserX />} title="Member not found" description="The record may have been merged or removed. Search again." />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isRefetching} />
        )}
      </div>
    );
  }

  const m = query.data;
  return (
    <div className="space-y-6">
      {header}
      {/* lg+: validity, follow-up and contact on the left; notes on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6">
      <AccessCard member={m} />

      <Button size="lg" fullWidth onClick={() => setFollowUpOpen(true)} leftIcon={<CalendarPlus aria-hidden className="size-5" />}>
        Start a follow-up
      </Button>

      <Card className="rounded-3xl">
        <SectionHeader title="Contact" as="h2" />
        <DescriptionList
          columns={1}
          items={[
            {
              label: 'Mobile',
              value: (
                <a href={`tel:${m.phone}`} className="focus-ring inline-flex min-h-11 items-center gap-2 rounded-lg font-semibold text-info-fg tabular">
                  <Phone aria-hidden className="size-4" /> {m.phone}
                </a>
              ),
            },
            { label: 'Emergency contact', value: <span className="tabular">{`${m.emergency_contact_name} · ${m.emergency_contact_phone}`}</span> },
            { label: 'Member since', value: <span className="tabular">{formatDate(m.joined_on)}</span> },
            { label: 'Open follow-ups', value: <span className="tabular">{m.open_tasks}</span> },
          ]}
        />
      </Card>
      </div>

      <div className="min-w-0">
      <NotesSection member={m} />
      </div>
      </div>

      <p className="text-xs text-muted">Payments, balances and health details are not shown to staff. Ask the gym owner if a member has a question about fees or health.</p>

      <FollowUpDialog
        open={followUpOpen}
        onOpenChange={setFollowUpOpen}
        memberId={m.id}
        membershipId={m.current_membership?.id}
        memberName={m.full_name}
      />
    </div>
  );
}

function AccessCard({ member: m }: { member: StaffMemberSummary }) {
  const ms = m.current_membership;
  const status = ms?.status ?? null;
  const days = ms ? daysUntil(ms.end_date) : null;
  const ok = status !== null && ACCESS_OK.has(status);
  return (
    <section aria-label="Membership validity" className="rounded-3xl border border-line bg-surface p-5">
      <div className="flex items-center gap-3">
        <Avatar name={m.full_name} src={m.photo_url} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-xl font-bold">{m.full_name}</h2>
          <p className="text-sm text-muted tabular">{m.member_code}</p>
        </div>
      </div>

      <div className="mt-5 flex items-center gap-4">
        <ProgressRing
          value={Math.max(days ?? 0, 0)}
          max={Math.max(30, days ?? 0)}
          size={104}
          thickness={10}
          tone={daysRemainingTone(days)}
          label="Days remaining in membership"
          valueText={days === null ? 'No membership' : `${days} days remaining`}
        >
          <span className="font-display text-2xl font-bold leading-none tabular">{days === null ? '—' : Math.max(days, 0)}</span>
          <span className="text-[11px] text-muted">days left</span>
        </ProgressRing>
        <div className="min-w-0 flex-1 space-y-2">
          <StatusChip status={status ?? 'none'} kind="membership" label={status ? undefined : 'No membership'} tone={status ? undefined : 'danger'} size="md" />
          {ms ? (
            <>
              <p className="text-sm font-semibold">{ms.plan_name}</p>
              <p className="text-sm text-muted tabular">
                {formatDate(ms.start_date)} – {formatDate(ms.end_date)}
              </p>
              {ms.freeze_start && ms.freeze_end && (
                <Chip tone="info">
                  Frozen {formatDate(ms.freeze_start, 'dd MMM')} – {formatDate(ms.freeze_end, 'dd MMM')}
                </Chip>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">No current membership on record.</p>
          )}
        </div>
      </div>

      <div
        role="status"
        className={`mt-5 flex items-start gap-3 rounded-2xl p-3 text-sm ${ok ? 'bg-mint/15 text-positive-fg' : 'bg-danger/15 text-danger-fg'}`}
      >
        {ok ? <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0" /> : <ShieldAlert aria-hidden className="mt-0.5 size-5 shrink-0" />}
        <p>
          <span className="font-semibold">{ok ? 'Membership valid for entry.' : 'Membership not valid for entry.'}</span>{' '}
          <span className="text-fg/80">
            {ok ? 'Normal access applies.' : 'Follow the gym’s manual exception policy and inform the gym owner.'}
          </span>
        </p>
      </div>
    </section>
  );
}

const noteSchema = z.object({
  category: z.enum(['general', 'front_desk', 'follow_up', 'locker', 'other']),
  body: z.string().trim().min(2, 'Write at least 2 characters.').max(1000, 'Keep the note under 1000 characters.'),
});
type NoteValues = z.infer<typeof noteSchema>;

function NotesSection({ member }: { member: StaffMemberSummary }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [archiving, setArchiving] = useState<MemberNote | null>(null);
  const once = useSingleFlight();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<NoteValues>({ resolver: zodResolver(noteSchema), defaultValues: { category: 'front_desk', body: '' } });

  const add = useMutation({
    mutationFn: (v: NoteValues) => api.members.addNote(member.id, v.body.trim(), v.category),
    onSuccess: () => {
      notify.success('Note added');
      reset({ category: 'front_desk', body: '' });
      void qc.invalidateQueries({ queryKey: staffKeys.member(member.id) });
    },
    onError: (e) => notify.error('Note not saved', userMessageForError(e)),
  });

  const archive = useMutation({
    mutationFn: ({ noteId, reason }: { noteId: string; reason: string }) => api.members.archiveNote(noteId, reason || undefined),
    onSuccess: () => {
      notify.success('Note archived');
      void qc.invalidateQueries({ queryKey: staffKeys.member(member.id) });
    },
    onError: (e) => notify.error('Note not archived', userMessageForError(e)),
  });

  return (
    <section aria-labelledby="notes-title" className="space-y-3">
      <SectionHeader title={<span id="notes-title">Operational notes</span>} description="Front-desk notes only." />

      {member.notes.length === 0 ? (
        <EmptyState compact icon={<StickyNote />} title="No notes yet" description="Add a short note other staff should know, like a locker number." />
      ) : (
        <Card padding="none" className="overflow-hidden rounded-3xl">
          <ul className="divide-y divide-line">
            {member.notes.map((n) => (
              <li key={n.id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <Chip tone="info">{NOTE_CATEGORY_LABEL[n.category] ?? n.category}</Chip>
                  <span className="text-xs text-muted">{timeAgo(n.created_at)}</span>
                </div>
                <p className="mt-2 whitespace-pre-line break-words text-sm">{n.body}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-xs text-muted">{n.created_by_name ?? 'Staff'}</span>
                  {n.created_by === user?.id && (
                    <Button size="sm" variant="ghost" onClick={() => setArchiving(n)} leftIcon={<Archive aria-hidden className="size-4" />}>
                      Archive
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="rounded-3xl">
        <form noValidate className="space-y-3" onSubmit={handleSubmit((v) => once(() => add.mutateAsync(v)))}>
          <h3 className="flex items-center gap-2 font-display text-base font-semibold">
            <NotebookPen aria-hidden className="size-4" /> Add a note
          </h3>
          <Select
            label="Type"
            options={(Object.keys(NOTE_CATEGORY_LABEL) as MemberNoteCategory[]).map((k) => ({ value: k, label: NOTE_CATEGORY_LABEL[k] }))}
            {...register('category')}
          />
          <Textarea
            label="Note"
            required
            rows={3}
            maxLength={1000}
            {...register('body')}
            error={errors.body?.message}
            hint="Operational information only. Never write health conditions or payment details here."
          />
          <Button type="submit" fullWidth variant="secondary" loading={add.isPending} loadingText="Saving…">
            Save note
          </Button>
        </form>
      </Card>

      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(o) => !o && setArchiving(null)}
        title="Archive this note?"
        description="It will be hidden from the member summary. The gym owner can still see it in the history."
        confirmLabel="Archive note"
        requireReason={false}
        onConfirm={async () => {
          if (!archiving) return;
          await archive.mutateAsync({ noteId: archiving.id, reason: '' });
          setArchiving(null);
        }}
      />
    </section>
  );
}
