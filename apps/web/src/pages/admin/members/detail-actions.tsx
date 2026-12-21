import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday } from '@/lib/dates';
import { deriveMemberStatus } from '@/lib/membership';
import { displayPhone, normaliseIndianPhone } from '@/lib/phone';
import { useT } from '@/lib/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  DateInput,
  Dialog,
  Input,
  ListItem,
  Notice,
  SearchInput,
  Select,
  StatusChip,
  Textarea,
  toast,
} from '@/components/ui';
import type { MemberDetail, MemberDuplicate } from '@/types/domain';
import { detailsSchema, type DetailsValues } from './registration-details';
import { useInvalidateMember } from './detail-memberships';

export function EditProfileDialog({ member, open, onOpenChange }: { member: MemberDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useT();
  const invalidate = useInvalidateMember(member.id);
  const { register, handleSubmit, formState: { errors } } = useForm<DetailsValues>({
    resolver: zodResolver(detailsSchema),
    values: {
      full_name: member.full_name,
      phone: normaliseIndianPhone(member.phone).national,
      email: member.email ?? '',
      date_of_birth: member.date_of_birth ?? '',
      address: member.address ?? '',
      emergency_contact_name: member.emergency_contact_name,
      emergency_contact_phone: normaliseIndianPhone(member.emergency_contact_phone).national,
      joined_on: member.joined_on,
      preferred_channel: member.preferred_channel,
      notes: member.notes ?? '',
    },
  });
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: DetailsValues) =>
      api.members.update(member.id, {
        full_name: v.full_name,
        phone: v.phone,
        email: v.email || '',
        date_of_birth: v.date_of_birth || '',
        address: v.address || '',
        emergency_contact_name: v.emergency_contact_name,
        emergency_contact_phone: v.emergency_contact_phone,
        joined_on: v.joined_on,
        preferred_channel: v.preferred_channel,
        notes: v.notes || '',
      }),
    onSuccess: () => {
      invalidate();
      toast.success(t('adminMembers.actions.profileUpdated'));
      onOpenChange(false);
    },
  });
  const dupError = save.isError && isApiError(save.error) && save.error.code === 'DUPLICATE_MEMBER';

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!save.isPending}
      size="lg"
      title={t('adminMembers.actions.editTitle')}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="edit-profile" loading={save.isPending} loadingText={t('common.saving')}>{t('adminMembers.actions.saveChanges')}</Button>
        </>
      }
    >
      <form id="edit-profile" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="grid gap-4 pb-2 sm:grid-cols-2">
        <Input label={t('adminMembers.profileForm.fullName')} required {...register('full_name')} error={errors.full_name?.message} />
        <Input label={t('adminMembers.profileForm.mobile')} required type="tel" inputMode="numeric" className="tabular" {...register('phone')} error={errors.phone?.message} />
        <Input label={t('adminMembers.profileForm.email')} optional type="email" {...register('email')} error={errors.email?.message} />
        <DateInput label={t('adminMembers.profileForm.dateOfBirth')} optional max={gymToday()} {...register('date_of_birth')} error={errors.date_of_birth?.message} />
        <Textarea label={t('adminMembers.profileForm.address')} optional rows={2} containerClassName="sm:col-span-2" {...register('address')} />
        <Input label={t('adminMembers.profileForm.emergencyName')} required {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
        <Input label={t('adminMembers.profileForm.emergencyMobile')} required type="tel" inputMode="numeric" className="tabular" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
        <DateInput label={t('adminMembers.profileForm.joinedOn')} required max={gymToday()} hint={t('adminMembers.profileForm.joinedOnHint')} {...register('joined_on')} error={errors.joined_on?.message} />
        <Select
          label={t('adminMembers.profileForm.channel')}
          required
          options={[
            { value: 'whatsapp', label: 'WhatsApp' },
            { value: 'email', label: t('adminMembers.profileForm.email') },
            { value: 'sms', label: 'SMS' },
            { value: 'none', label: t('adminMembers.profileForm.channelNone') },
          ]}
          {...register('preferred_channel')}
          error={errors.preferred_channel?.message}
        />
        <Textarea label={t('adminMembers.profileForm.internalNote')} optional rows={2} containerClassName="sm:col-span-2" hint={t('adminMembers.profileForm.internalNoteHint')} {...register('notes')} />
        {save.isError && (
          <Notice tone="danger" className="sm:col-span-2" title={dupError ? t('adminMembers.actions.duplicateTitle') : t('adminMembers.actions.notSaved')}>
            {dupError ? t('adminMembers.actions.duplicateBody') : userMessageForError(save.error)}
          </Notice>
        )}
      </form>
    </Dialog>
  );
}

export function DeactivateDialog({ member, open, onOpenChange }: { member: MemberDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useT();
  const invalidate = useInvalidateMember(member.id);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      destructive
      title={t('adminMembers.actions.deactivateTitle', { name: member.full_name })}
      description={t('adminMembers.actions.deactivateDescription')}
      confirmLabel={t('adminMembers.actions.deactivateConfirm')}
      reasonLabel={t('adminMembers.actions.deactivateReason')}
      onConfirm={async (reason) => {
        try {
          await api.members.deactivate(member.id, reason);
          invalidate();
          toast.success(t('adminMembers.actions.deactivated'));
        } catch (e) {
          toast.error(t('adminMembers.actions.deactivateFailed'), { description: userMessageForError(e) });
          throw e;
        }
      }}
    />
  );
}

export function ReactivateDialog({ member, open, onOpenChange }: { member: MemberDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useT();
  const invalidate = useInvalidateMember(member.id);
  const nextStatus = deriveMemberStatus(member.memberships, { expiringSoonDays: 7 });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('adminMembers.actions.reactivateTitle', { name: member.full_name })}
      description={t('adminMembers.actions.reactivateDescription')}
      confirmLabel={t('adminMembers.actions.reactivateConfirm')}
      requireReason={false}
      onConfirm={async () => {
        try {
          await api.members.update(member.id, { status: nextStatus });
          invalidate();
          toast.success(t('adminMembers.actions.reactivated'));
        } catch (e) {
          toast.error(t('adminMembers.actions.reactivateFailed'), { description: userMessageForError(e) });
          throw e;
        }
      }}
    />
  );
}

/**
 * Merge this (source) record into another (target) record. Authorised admin only; requires explicit confirmation and a reason.
 * Source history moves to the target; the source is retained as a merged stub for audit.
 */
export function MergeDialog({ member, open, onOpenChange }: { member: MemberDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const invalidate = useInvalidateMember(member.id);
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search, 300).trim();
  const [target, setTarget] = useState<MemberDuplicate | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);

  const suggestions = useQuery({ queryKey: ['member-duplicates', member.id], queryFn: () => api.members.duplicates(member.phone, member.id), enabled: open });
  const results = useQuery({
    queryKey: ['members', { search: term, page_size: 8, merge: true }],
    queryFn: () => api.members.list({ search: term, page_size: 8, status: 'all' }),
    enabled: open && term.length >= 2,
  });
  const candidates: MemberDuplicate[] = term.length >= 2
    ? (results.data?.rows ?? [])
        .filter((m) => m.id !== member.id && m.status !== 'cancelled')
        .map((m) => ({ id: m.id, member_code: m.member_code, full_name: m.full_name, phone: m.phone, status: m.status, joined_on: m.joined_on, match_reason: 'Search result' }))
    : suggestions.data ?? [];

  const merge = useMutation({
    meta: { silentError: true },
    mutationFn: () => api.members.merge(member.id, target!.id, reason.trim()),
    onSuccess: () => {
      invalidate();
      // History moved to the kept record: drop every cached member-scoped query (the kept record may have been
      // viewed in the last 30 s and would otherwise open without the merged memberships, notes or health data).
      for (const key of ['member', 'member-notes', 'member-preferences', 'member-duplicates', 'health', 'health-access-log', 'notifications', 'privacy-requests', 'audit']) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
      toast.success(t('adminMembers.actions.merged'), { description: t('adminMembers.actions.mergedDescription', { code: target!.member_code }) });
      onOpenChange(false);
      navigate(`/admin/members/${target!.id}`);
    },
  });

  const close = (o: boolean) => {
    if (!o) {
      setTarget(null);
      setConfirmed(false);
      setReason('');
      setTouched(false);
      setSearch('');
      merge.reset();
    }
    onOpenChange(o);
  };
  const reasonInvalid = reason.trim().length < 10;

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      dismissible={!merge.isPending}
      size="lg"
      title={t('adminMembers.actions.mergeTitle')}
      description={t('adminMembers.actions.mergeDescription', { name: member.full_name, code: member.member_code })}
      footer={
        <>
          <Button variant="secondary" onClick={() => close(false)} disabled={merge.isPending}>{t('common.cancel')}</Button>
          <Button
            variant="danger"
            loading={merge.isPending}
            loadingText={t('adminMembers.actions.merging')}
            disabled={!target}
            onClick={() => {
              setTouched(true);
              if (!confirmed || reasonInvalid) return;
              merge.mutate();
            }}
          >
            {t('adminMembers.actions.mergeConfirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 pb-2">
        <Notice tone="warn" icon={<AlertTriangle />}>
          {t('adminMembers.actions.mergeWarning')}
        </Notice>
        {!target ? (
          <>
            <SearchInput value={search} onChange={setSearch} label={t('adminMembers.actions.findRecord')} placeholder={t('adminMembers.actions.searchPlaceholder')} />
            <p className="text-xs text-muted">{term.length >= 2 ? t('adminMembers.actions.searchResults') : t('adminMembers.actions.sameMobile')}</p>
            <ul className="max-h-64 divide-y divide-line overflow-auto rounded-2xl border border-line">
              {(suggestions.isPending || results.isFetching) && <li className="p-3 text-sm text-muted">{t('adminMembers.actions.searching')}</li>}
              {candidates.map((c) => (
                <li key={c.id}>
                  <ListItem onClick={() => setTarget(c)} title={c.full_name} subtitle={<span className="tabular">{c.member_code} · {displayPhone(c.phone)} · {t('adminMembers.actions.joinedOn', { date: formatDate(c.joined_on) })}</span>} trailing={<StatusChip status={c.status} kind="member" />} />
                </li>
              ))}
              {!suggestions.isPending && !results.isFetching && candidates.length === 0 && <li className="p-3 text-sm text-muted">{t('adminMembers.actions.noMatches')}</li>}
            </ul>
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-line p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t('adminMembers.actions.mergedAway')}</p>
                <p className="mt-1 font-semibold">{member.full_name}</p>
                <p className="text-xs tabular text-muted">{member.member_code} · {displayPhone(member.phone)}</p>
              </div>
              <div className="rounded-2xl border border-brand bg-brand/10 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t('adminMembers.actions.recordKept')}</p>
                <p className="mt-1 font-semibold">{target.full_name}</p>
                <p className="text-xs tabular text-muted">{target.member_code} · {displayPhone(target.phone)}</p>
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setTarget(null)}>{t('adminMembers.actions.chooseDifferent')}</Button>
            <Checkbox
              label={t('adminMembers.actions.confirmSame')}
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              error={touched && !confirmed ? t('adminMembers.actions.confirmFirst') : undefined}
            />
            <Textarea
              label={t('adminMembers.actions.mergeReason')}
              required
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setTouched(true)}
              error={touched && reasonInvalid ? t('adminMembers.actions.reasonMin10') : undefined}
            />
          </>
        )}
        {merge.isError && <Notice tone="danger">{userMessageForError(merge.error)}</Notice>}
      </div>
    </Dialog>
  );
}
