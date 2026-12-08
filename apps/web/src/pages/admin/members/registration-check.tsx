import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, Search, UserCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { displayPhone, normaliseIndianPhone } from '@/lib/phone';
import { formatDate } from '@/lib/dates';
import { useT } from '@/lib/i18n';
import { Button, Card, Checkbox, Input, Notice, RadioGroup, StatusChip, Textarea, buttonStyles } from '@/components/ui';
import type { MemberDuplicate } from '@/types/domain';

export interface DuplicateReview {
  /** Mobile number the operator checked (national 10 digits) — prefilled into the details step. */
  phone: string;
  /** Possible duplicates that were shown to the operator. */
  matches: MemberDuplicate[];
  /** Set only when the operator explicitly confirmed this is a different person. */
  override: { reason: string } | null;
}

type Mode = 'mobile' | 'member_id';

/**
 * Step 1 — duplicate check (SOP 3.1 / PRD FR-03). A possible duplicate is never created silently:
 * continuing requires an explicit confirmation and a written reason, which is recorded with the new member.
 */
export function DuplicateCheckStep({ initial, onContinue }: { initial: DuplicateReview | null; onContinue: (review: DuplicateReview) => void }) {
  const t = useT();
  const [mode, setMode] = useState<Mode>('mobile');
  const [value, setValue] = useState(initial?.phone ?? '');
  const [inputError, setInputError] = useState<string | null>(null);
  const [result, setResult] = useState<{ phone: string; matches: MemberDuplicate[] } | null>(
    initial ? { phone: initial.phone, matches: initial.matches } : null,
  );
  const [confirmDifferent, setConfirmDifferent] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);

  const check = useMutation({
    meta: { silentError: true },
    mutationFn: async (): Promise<{ phone: string; matches: MemberDuplicate[] }> => {
      if (mode === 'mobile') {
        const phone = normaliseIndianPhone(value);
        const matches = await api.members.duplicates(phone.e164);
        return { phone: phone.national, matches };
      }
      const term = value.trim();
      const page = await api.members.list({ search: term, page_size: 5, status: 'all' });
      const matches = page.rows
        .filter((m) => m.member_code.toLowerCase() === term.toLowerCase() || m.member_code.toLowerCase().includes(term.toLowerCase()))
        .map<MemberDuplicate>((m) => ({
          id: m.id,
          member_code: m.member_code,
          full_name: m.full_name,
          phone: m.phone,
          status: m.status,
          joined_on: m.joined_on,
          match_reason: 'Matching member ID',
        }));
      return { phone: '', matches };
    },
    onSuccess: (data) => {
      setResult(data);
      setConfirmDifferent(false);
      setReason('');
      setTouched(false);
    },
  });

  function runCheck(e: React.FormEvent) {
    e.preventDefault();
    if (mode === 'mobile' && !normaliseIndianPhone(value).valid) {
      setInputError(t('adminMembers.check.invalidMobile'));
      return;
    }
    if (mode === 'member_id' && value.trim().length < 3) {
      setInputError(t('adminMembers.check.invalidMemberId'));
      return;
    }
    setInputError(null);
    check.mutate();
  }

  const matches = result?.matches ?? [];
  const reasonInvalid = reason.trim().length < 10;

  function proceed() {
    if (!result) return;
    if (matches.length > 0) {
      setTouched(true);
      if (!confirmDifferent || reasonInvalid) return;
      onContinue({ phone: result.phone, matches, override: { reason: reason.trim() } });
      return;
    }
    onContinue({ phone: result.phone, matches: [], override: null });
  }

  return (
    <div className="space-y-5">
      <Card as="section" aria-labelledby="dup-title">
        <h2 id="dup-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.check.title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('adminMembers.check.description')}</p>
        <form noValidate onSubmit={runCheck} className="mt-4 space-y-4">
          <RadioGroup
            name="dup-mode"
            label={t('adminMembers.check.searchBy')}
            value={mode}
            onChange={(v) => {
              setMode(v as Mode);
              setValue('');
              setResult(null);
              setInputError(null);
            }}
            options={[
              { value: 'mobile', label: t('adminMembers.check.mobile'), description: t('adminMembers.check.mobileHint') },
              { value: 'member_id', label: t('adminMembers.check.memberId'), description: t('adminMembers.check.memberIdHint') },
            ]}
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <Input
              containerClassName="sm:w-80"
              label={mode === 'mobile' ? t('adminMembers.check.mobile') : t('adminMembers.check.memberId')}
              required
              type={mode === 'mobile' ? 'tel' : 'text'}
              inputMode={mode === 'mobile' ? 'numeric' : 'text'}
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={mode === 'mobile' ? '98765 43210' : 'RG-2026-0001'}
              hint={mode === 'mobile' ? t('adminMembers.check.mobileInputHint') : undefined}
              error={inputError}
              className="tabular"
            />
            <Button type="submit" variant="secondary" className="sm:mt-7" loading={check.isPending} loadingText={t('adminMembers.check.checking')} leftIcon={<Search aria-hidden className="size-4" />}>
              {t('adminMembers.check.check')}
            </Button>
          </div>
          {check.isError && (
            <Notice tone="danger" title={t('adminMembers.check.failedTitle')}>
              {userMessageForError(check.error)} {t('adminMembers.check.failedRetry')}
            </Notice>
          )}
        </form>
      </Card>

      {result && matches.length === 0 && (
        <Notice tone="positive" icon={<UserCheck />} title={t('adminMembers.check.noneTitle')}>
          {mode === 'mobile' ? t('adminMembers.check.noneMobile', { phone: displayPhone(result.phone) }) : t('adminMembers.check.noneId')}
        </Notice>
      )}

      {result && matches.length > 0 && (
        <Card as="section" aria-labelledby="dup-found" className="border-brand/60">
          <div className="flex items-start gap-3">
            <AlertTriangle aria-hidden className="mt-0.5 size-5 shrink-0 text-warn-fg" />
            <div>
              <h2 id="dup-found" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.check.foundTitle')}</h2>
              <p className="mt-1 text-sm text-muted">
                {t('adminMembers.check.foundDescription')}
              </p>
            </div>
          </div>
          <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
            {matches.map((m) => (
              <li key={m.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-semibold">{m.full_name}</p>
                  <p className="text-xs tabular text-muted">
                    {m.member_code} · {displayPhone(m.phone)} · {t('adminMembers.check.joinedOn', { date: formatDate(m.joined_on) })} · {m.match_reason}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusChip status={m.status} kind="member" />
                  <Link to={`/admin/members/${m.id}`} target="_blank" rel="noopener" className={buttonStyles({ variant: 'secondary', size: 'sm' })}>
                    {t('adminMembers.check.openRecord')} <ExternalLink aria-hidden className="size-3.5" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>

          {mode === 'mobile' && (
            <div className="mt-5 space-y-3 rounded-2xl bg-surface-sunken p-4">
              <p className="text-sm font-semibold">{t('adminMembers.check.differentPerson')}</p>
              <Checkbox
                label={t('adminMembers.check.confirmDifferent')}
                description={t('adminMembers.check.confirmDifferentHint')}
                checked={confirmDifferent}
                onChange={(e) => setConfirmDifferent(e.target.checked)}
                error={touched && !confirmDifferent ? t('adminMembers.check.confirmFirst') : undefined}
              />
              <Textarea
                label={t('adminMembers.check.reason')}
                required
                rows={2}
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onBlur={() => setTouched(true)}
                placeholder={t('adminMembers.check.reasonPlaceholder')}
                error={touched && reasonInvalid ? t('adminMembers.check.reasonMin10') : undefined}
              />
            </div>
          )}
          {mode === 'member_id' && (
            <p className="mt-4 text-sm text-muted">{t('adminMembers.check.searchByMobile')}</p>
          )}
        </Card>
      )}

      <div className="flex justify-end">
        <Button
          onClick={proceed}
          disabled={!result || (matches.length > 0 && mode === 'member_id')}
          variant={matches.length > 0 ? 'secondary' : 'primary'}
        >
          {matches.length > 0 ? t('adminMembers.check.continueDifferent') : t('adminMembers.check.continueDetails')}
        </Button>
      </div>
    </div>
  );
}
