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
import { translate, useT, type TKey } from '@/lib/i18n';
import { staffKeys } from './shared';
import { FollowUpDialog } from './FollowUpDialog';
import { MemberGoalsPanel } from '@/components/goals/MemberGoalsPanel';
import { useSingleFlight } from '@/hooks/useSingleFlight';

const NOTE_CATEGORY_KEY = {
  general: 'staff.notes.categories.general',
  front_desk: 'staff.notes.categories.frontDesk',
  follow_up: 'staff.notes.categories.followUp',
  locker: 'staff.notes.categories.locker',
  other: 'staff.notes.categories.misc',
} as const satisfies Record<MemberNoteCategory, TKey>;
const NOTE_CATEGORIES = Object.keys(NOTE_CATEGORY_KEY) as MemberNoteCategory[];
const noteCategoryLabel = (category: MemberNoteCategory) => translate(NOTE_CATEGORY_KEY[category]);

/** Statuses that allow normal gym entry. Anything else follows the manual exception policy (SOP 9.2). */
const ACCESS_OK = new Set(['active', 'expiring_soon']);

export default function StaffMemberSummary() {
  const t = useT();
  const { id = '' } = useParams();
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const query = useQuery({
    queryKey: staffKeys.member(id),
    queryFn: () => api.members.staffSummary(id),
    enabled: Boolean(id),
    retry: (count, error) => !(isApiError(error) && ['FORBIDDEN', 'NOT_FOUND'].includes(error.code)) && count < 2,
  });

  const header = <PageHeader title={t('staff.summary.title')} backTo="/staff/members" backLabel={t('staff.summary.back')} />;

  if (query.isPending) {
    return (
      <div>
        {header}
        <LoadingState variant="detail" label={t('staff.summary.loading')} />
      </div>
    );
  }
  if (query.isError) {
    const code = isApiError(query.error) ? query.error.code : undefined;
    return (
      <div>
        {header}
        {code === 'FORBIDDEN' ? (
          <PermissionDenied description={t('staff.summary.denied')} backTo="/staff/members" backLabel={t('staff.summary.backToSearch')} />
        ) : code === 'NOT_FOUND' ? (
          <EmptyState icon={<UserX />} title={t('staff.summary.notFoundTitle')} description={t('staff.summary.notFoundBody')} />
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
        {t('staff.summary.startFollowUp')}
      </Button>

      <Card className="rounded-3xl">
        <SectionHeader title={t('staff.summary.contact')} as="h2" />
        <DescriptionList
          columns={1}
          items={[
            {
              label: t('staff.summary.mobile'),
              value: (
                <a href={`tel:${m.phone}`} className="focus-ring inline-flex min-h-11 items-center gap-2 rounded-lg font-semibold text-info-fg tabular">
                  <Phone aria-hidden className="size-4" /> {m.phone}
                </a>
              ),
            },
            { label: t('staff.summary.emergency'), value: <span className="tabular">{`${m.emergency_contact_name} · ${m.emergency_contact_phone}`}</span> },
            { label: t('staff.summary.memberSince'), value: <span className="tabular">{formatDate(m.joined_on)}</span> },
            { label: t('staff.summary.openFollowUps'), value: <span className="tabular">{m.open_tasks}</span> },
          ]}
        />
      </Card>
      </div>

      <div className="min-w-0 space-y-6">
      <NotesSection member={m} />
      <section aria-labelledby="goals-title" className="space-y-3">
        <SectionHeader title={<span id="goals-title">{t('staff.summary.goals')}</span>} description={t('staff.summary.goalsBody')} />
        <MemberGoalsPanel memberId={m.id} />
      </section>
      </div>
      </div>

      <p className="text-xs text-muted">{t('staff.summary.hiddenNote')}</p>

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
  const t = useT();
  const ms = m.current_membership;
  const status = ms?.status ?? null;
  const days = ms ? daysUntil(ms.end_date) : null;
  const ok = status !== null && ACCESS_OK.has(status);
  return (
    <section aria-label={t('staff.summary.validity')} className="rounded-3xl border border-line bg-surface p-5">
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
          label={t('staff.summary.daysRemainingLabel')}
          valueText={days === null ? t('staff.summary.noMembership') : t('staff.summary.daysRemaining', { count: days })}
        >
          <span className="font-display text-2xl font-bold leading-none tabular">{days === null ? '—' : Math.max(days, 0)}</span>
          <span className="text-[11px] text-muted">{t('staff.summary.daysLeft')}</span>
        </ProgressRing>
        <div className="min-w-0 flex-1 space-y-2">
          <StatusChip status={status ?? 'none'} kind="membership" label={status ? undefined : t('staff.summary.noMembership')} tone={status ? undefined : 'danger'} size="md" />
          {ms ? (
            <>
              <p className="text-sm font-semibold">{ms.plan_name}</p>
              <p className="text-sm text-muted tabular">
                {formatDate(ms.start_date)} – {formatDate(ms.end_date)}
              </p>
              {ms.freeze_start && ms.freeze_end && (
                <Chip tone="info">
                  {t('staff.summary.frozen', { from: formatDate(ms.freeze_start, 'dd MMM'), to: formatDate(ms.freeze_end, 'dd MMM') })}
                </Chip>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">{t('staff.summary.noCurrent')}</p>
          )}
        </div>
      </div>

      <div
        role="status"
        className={`mt-5 flex items-start gap-3 rounded-2xl p-3 text-sm ${ok ? 'bg-mint/15 text-positive-fg' : 'bg-danger/15 text-danger-fg'}`}
      >
        {ok ? <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0" /> : <ShieldAlert aria-hidden className="mt-0.5 size-5 shrink-0" />}
        <p>
          <span className="font-semibold">{ok ? t('staff.summary.validTitle') : t('staff.summary.invalidTitle')}</span>{' '}
          <span className="text-fg/80">
            {ok ? t('staff.summary.validBody') : t('staff.summary.invalidBody')}
          </span>
        </p>
      </div>
    </section>
  );
}

const noteSchema = z.object({
  category: z.enum(['general', 'front_desk', 'follow_up', 'locker', 'other']),
  body: z
    .string()
    .trim()
    .min(2, { error: () => translate('staff.notes.tooShort') })
    .max(1000, { error: () => translate('staff.notes.tooLong') }),
});
type NoteValues = z.infer<typeof noteSchema>;

function NotesSection({ member }: { member: StaffMemberSummary }) {
  const t = useT();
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
      notify.success(t('staff.notes.added'));
      reset({ category: 'front_desk', body: '' });
      void qc.invalidateQueries({ queryKey: staffKeys.member(member.id) });
    },
    onError: (e) => notify.error(t('staff.notes.notSaved'), userMessageForError(e)),
  });

  const archive = useMutation({
    mutationFn: ({ noteId, reason }: { noteId: string; reason: string }) => api.members.archiveNote(noteId, reason || undefined),
    onSuccess: () => {
      notify.success(t('staff.notes.archived'));
      void qc.invalidateQueries({ queryKey: staffKeys.member(member.id) });
    },
    onError: (e) => notify.error(t('staff.notes.notArchived'), userMessageForError(e)),
  });

  return (
    <section aria-labelledby="notes-title" className="space-y-3">
      <SectionHeader title={<span id="notes-title">{t('staff.notes.title')}</span>} description={t('staff.notes.description')} />

      {member.notes.length === 0 ? (
        <EmptyState compact icon={<StickyNote />} title={t('staff.notes.emptyTitle')} description={t('staff.notes.emptyBody')} />
      ) : (
        <Card padding="none" className="overflow-hidden rounded-3xl">
          <ul className="divide-y divide-line">
            {member.notes.map((n) => (
              <li key={n.id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <Chip tone="info">{NOTE_CATEGORIES.includes(n.category) ? noteCategoryLabel(n.category) : n.category}</Chip>
                  <span className="text-xs text-muted">{timeAgo(n.created_at)}</span>
                </div>
                <p className="mt-2 whitespace-pre-line break-words text-sm">{n.body}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-xs text-muted">{n.created_by_name ?? t('staff.notes.staff')}</span>
                  {n.created_by === user?.id && (
                    <Button size="sm" variant="ghost" onClick={() => setArchiving(n)} leftIcon={<Archive aria-hidden className="size-4" />}>
                      {t('staff.notes.archive')}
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
            <NotebookPen aria-hidden className="size-4" /> {t('staff.notes.add')}
          </h3>
          <Select
            label={t('staff.notes.type')}
            options={NOTE_CATEGORIES.map((k) => ({ value: k, label: noteCategoryLabel(k) }))}
            {...register('category')}
          />
          <Textarea
            label={t('staff.notes.note')}
            required
            rows={3}
            maxLength={1000}
            {...register('body')}
            error={errors.body?.message}
            hint={t('staff.notes.hint')}
          />
          <Button type="submit" fullWidth variant="secondary" loading={add.isPending} loadingText={t('common.saving')}>
            {t('staff.notes.save')}
          </Button>
        </form>
      </Card>

      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(o) => !o && setArchiving(null)}
        title={t('staff.notes.archiveTitle')}
        description={t('staff.notes.archiveBody')}
        confirmLabel={t('staff.notes.archiveConfirm')}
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
