import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PauseCircle, PlayCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { addDaysToDate, formatDate, gymToday } from '@/lib/dates';
import { T, getLanguage, translateIn, useT, type TKey } from '@/lib/i18n';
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
import type { MemberListItem, PausedMember } from '@/types/domain';
import { outboxQueryKey } from './outbox-panel';

export const pausedMembersKey = ['notifications', 'paused-members'] as const;
const prefsKey = (id: string) => ['notification-preferences', id] as const;

/** Per-member reminder pauses (notifications.pausedMembers: pauses ending today or later). */
export function PausesPanel() {
  const qc = useQueryClient();
  const t = useT();
  const online = useOnlineStatus();
  const today = gymToday();
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search.trim(), 300);
  const [pausing, setPausing] = useState<MemberListItem | null>(null);
  const [resuming, setResuming] = useState<PausedMember | null>(null);

  const pausedQ = useQuery({ queryKey: pausedMembersKey, queryFn: () => api.notifications.pausedMembers() });
  const paused = (pausedQ.data ?? []).filter((p) => p.paused_until >= today).sort((a, b) => a.paused_until.localeCompare(b.paused_until));

  const results = useQuery({
    queryKey: ['members', 'pause-search', debounced],
    queryFn: () => api.members.list({ search: debounced, page_size: 8 }),
    enabled: debounced.length >= 2,
  });

  const resume = useMutation({
    mutationFn: (memberId: string) => api.notifications.resumeMember(memberId),
    meta: { silentError: true },
    onSuccess: (_d, memberId) => {
      toast.success(t('adminComms.pauses.resumed'));
      void qc.invalidateQueries({ queryKey: prefsKey(memberId) });
      void qc.invalidateQueries({ queryKey: pausedMembersKey });
    },
  });

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card as="section">
        <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminComms.pauses.title')}</h2>
        <p className="mb-3 text-sm text-muted">{t('adminComms.pauses.intro')}</p>
        {pausedQ.isPending ? (
          <LoadingState label={t('adminComms.pauses.loading')} />
        ) : pausedQ.isError ? (
          <ErrorState compact error={pausedQ.error} onRetry={() => void pausedQ.refetch()} retrying={pausedQ.isRefetching} />
        ) : paused.length === 0 ? (
          <EmptyState compact icon={<PauseCircle />} title={t('adminComms.pauses.empty')} description={t('adminComms.pauses.emptyHint')} />
        ) : (
          <ul className="divide-y divide-line rounded-2xl border border-line">
            {paused.map((p) => (
              <li key={p.member_id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-fg"><Link to={`/admin/members/${p.member_id}`} className="hover:underline">{p.member_name}</Link> <span className="tabular text-xs text-muted">{p.member_code}</span></p>
                  <p className="text-xs text-muted"><T k="adminComms.pauses.until" values={{ date: <span className="tabular">{formatDate(p.paused_until)}</span> }} />{p.pause_reason ? ` · ${p.pause_reason}` : ''}</p>
                  <p className="text-xs text-muted"><T k="adminComms.pauses.pausedOn" values={{ date: <span className="tabular">{formatDate(p.paused_at)}</span> }} />{p.paused_by_name ? ` ${t('adminComms.pauses.pausedBy', { name: p.paused_by_name })}` : ''}</p>
                </div>
                <Button size="sm" variant="secondary" disabled={!online} onClick={() => setResuming(p)} leftIcon={<PlayCircle aria-hidden className="size-4" />}>{t('adminComms.pauses.resume')}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card as="section">
        <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminComms.pauses.pauseTitle')}</h2>
        <p className="mb-3 text-sm text-muted">{t('adminComms.pauses.pauseIntro')}</p>
        <SearchInput value={search} onChange={setSearch} label={t('adminComms.pauses.findMember')} placeholder={t('adminComms.pauses.findPlaceholder')} />
        <div className="mt-3">
          {debounced.length < 2 ? (
            <p className="text-sm text-muted">{t('adminComms.pauses.typeMore')}</p>
          ) : results.isPending ? (
            <LoadingState label={t('adminComms.pauses.searching')} />
          ) : results.isError ? (
            <ErrorState compact error={results.error} onRetry={() => void results.refetch()} />
          ) : results.data.rows.length === 0 ? (
            <EmptyState compact title={t('adminComms.pauses.noneFound')} />
          ) : (
            <ul className="divide-y divide-line rounded-2xl border border-line">
              {results.data.rows.map((m) => (
                <li key={m.id}>
                  <ListItem title={m.full_name} subtitle={<span className="tabular">{m.member_code} · {m.phone}</span>} hideChevron
                    trailing={<Button size="sm" variant="ghost" disabled={!online} onClick={() => setPausing(m)} leftIcon={<PauseCircle aria-hidden className="size-4" />}>{t('adminComms.pauses.pause')}</Button>} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <PauseDialog member={pausing} onClose={() => setPausing(null)} onDone={(id) => {
        void qc.invalidateQueries({ queryKey: prefsKey(id) });
        void qc.invalidateQueries({ queryKey: pausedMembersKey });
        void qc.invalidateQueries({ queryKey: outboxQueryKey });
      }} />

      <ConfirmDialog
        open={Boolean(resuming)}
        onOpenChange={(open) => { if (!open) setResuming(null); }}
        title={t('adminComms.pauses.resumeTitle')}
        description={resuming ? t('adminComms.pauses.resumeDescription', { name: resuming.member_name }) : undefined}
        confirmLabel={t('adminComms.pauses.resumeConfirm')}
        requireReason={false}
        loading={resume.isPending}
        onConfirm={async () => {
          if (!resuming) return;
          try { await resume.mutateAsync(resuming.member_id); } catch (error) {
            toast.error(t('adminComms.pauses.resumeFailed'), { description: userMessageForError(error) });
            throw error;
          }
        }}
      />
    </div>
  );
}

const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });
const pauseSchema = z.object({
  until: z.string().min(1, msg('adminComms.pauses.chooseEnd')),
  reason: z.string().trim().min(5, msg('adminComms.pauses.reasonShort')).max(300, msg('adminComms.pauses.reasonLong')),
});
type PauseForm = z.infer<typeof pauseSchema>;

function PauseDialog({ member, onClose, onDone }: { member: MemberListItem | null; onClose: () => void; onDone: (id: string) => void }) {
  const today = gymToday();
  const t = useT();
  const online = useOnlineStatus();
  const schema = pauseSchema.refine((v) => v.until >= today, { ...msg('adminComms.pauses.endPast'), path: ['until'] });
  const { register, handleSubmit, reset, formState: { errors } } = useForm<PauseForm>({ resolver: zodResolver(schema), defaultValues: { until: addDaysToDate(today, 14), reason: '' } });
  const pause = useMutation({
    mutationFn: (v: PauseForm) => api.notifications.pauseMember(member!.id, v.until, v.reason),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success(t('adminComms.pauses.paused'), { description: member?.full_name });
      onDone(member!.id);
      reset();
      onClose();
    },
  });
  return (
    <Dialog open={Boolean(member)} onOpenChange={(open) => { if (!open) onClose(); }} dismissible={!pause.isPending}
      title={t('adminComms.pauses.dialogTitle')} description={member ? `${member.full_name} (${member.member_code})` : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={pause.isPending}>{t('common.cancel')}</Button>
        <Button type="submit" form="pause-form" loading={pause.isPending} loadingText={t('adminComms.pauses.pausing')} disabled={!online}>{t('adminComms.pauses.submit')}</Button>
      </>}>
      <form id="pause-form" noValidate className="space-y-4" onSubmit={handleSubmit((v) => pause.mutate(v))}>
        <DateInput label={t('adminComms.pauses.untilLabel')} required min={today} {...register('until')} error={errors.until?.message} />
        <Textarea label={t('adminComms.shared.reason')} required rows={3} hint={t('adminComms.pauses.reasonHint')} {...register('reason')} error={errors.reason?.message} />
        <Notice tone="info">{t('adminComms.pauses.dialogNotice')}</Notice>
        {pause.isError && <Notice tone="danger">{userMessageForError(pause.error)}</Notice>}
      </form>
    </Dialog>
  );
}
