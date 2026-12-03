import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, Search, UserCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { displayPhone, normaliseIndianPhone } from '@/lib/phone';
import { formatDate } from '@/lib/dates';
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
      setInputError('Enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (mode === 'member_id' && value.trim().length < 3) {
      setInputError('Enter the member ID, for example RG-2026-0001.');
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
        <h2 id="dup-title" className="font-display text-lg font-semibold">Check for an existing member</h2>
        <p className="mt-1 text-sm text-muted">Search before registering so the same person is not added twice.</p>
        <form noValidate onSubmit={runCheck} className="mt-4 space-y-4">
          <RadioGroup
            name="dup-mode"
            label="Search by"
            value={mode}
            onChange={(v) => {
              setMode(v as Mode);
              setValue('');
              setResult(null);
              setInputError(null);
            }}
            options={[
              { value: 'mobile', label: 'Mobile number', description: 'Recommended for new registrations' },
              { value: 'member_id', label: 'Member ID', description: 'If the person says they were a member before' },
            ]}
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <Input
              containerClassName="sm:w-80"
              label={mode === 'mobile' ? 'Mobile number' : 'Member ID'}
              required
              type={mode === 'mobile' ? 'tel' : 'text'}
              inputMode={mode === 'mobile' ? 'numeric' : 'text'}
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={mode === 'mobile' ? '98765 43210' : 'RG-2026-0001'}
              hint={mode === 'mobile' ? '10-digit Indian mobile number' : undefined}
              error={inputError}
              className="tabular"
            />
            <Button type="submit" variant="secondary" className="sm:mt-7" loading={check.isPending} loadingText="Checking…" leftIcon={<Search aria-hidden className="size-4" />}>
              Check
            </Button>
          </div>
          {check.isError && (
            <Notice tone="danger" title="The check could not be completed">
              {userMessageForError(check.error)} Please retry — registration cannot continue until the check succeeds.
            </Notice>
          )}
        </form>
      </Card>

      {result && matches.length === 0 && (
        <Notice tone="positive" icon={<UserCheck />} title="No existing member found">
          {mode === 'mobile' ? `No member uses ${displayPhone(result.phone)}. You can continue with registration.` : 'No member has this ID. Check the mobile number too if you are unsure.'}
        </Notice>
      )}

      {result && matches.length > 0 && (
        <Card as="section" aria-labelledby="dup-found" className="border-brand/60">
          <div className="flex items-start gap-3">
            <AlertTriangle aria-hidden className="mt-0.5 size-5 shrink-0 text-warn-fg" />
            <div>
              <h2 id="dup-found" className="font-display text-lg font-semibold">Possible existing member</h2>
              <p className="mt-1 text-sm text-muted">
                Review these records first. If this is the same person, open their record and renew instead of registering again.
              </p>
            </div>
          </div>
          <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
            {matches.map((m) => (
              <li key={m.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-semibold">{m.full_name}</p>
                  <p className="text-xs tabular text-muted">
                    {m.member_code} · {displayPhone(m.phone)} · joined {formatDate(m.joined_on)} · {m.match_reason}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusChip status={m.status} kind="member" />
                  <Link to={`/admin/members/${m.id}`} target="_blank" rel="noopener" className={buttonStyles({ variant: 'secondary', size: 'sm' })}>
                    Open record <ExternalLink aria-hidden className="size-3.5" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>

          {mode === 'mobile' && (
            <div className="mt-5 space-y-3 rounded-2xl bg-surface-sunken p-4">
              <p className="text-sm font-semibold">Registering a different person with the same mobile number?</p>
              <Checkbox
                label="I have reviewed the records above and confirm this is a different person"
                description="For example, family members sharing one phone. The override and your reason are saved to the audit log for admin review."
                checked={confirmDifferent}
                onChange={(e) => setConfirmDifferent(e.target.checked)}
                error={touched && !confirmDifferent ? 'Please confirm before continuing.' : undefined}
              />
              <Textarea
                label="Reason for continuing"
                required
                rows={2}
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onBlur={() => setTouched(true)}
                placeholder="e.g. Sister of existing member; shares the family phone"
                error={touched && reasonInvalid ? 'Enter a reason of at least 10 characters.' : undefined}
              />
            </div>
          )}
          {mode === 'member_id' && (
            <p className="mt-4 text-sm text-muted">To register a new person, search by their mobile number instead.</p>
          )}
        </Card>
      )}

      <div className="flex justify-end">
        <Button
          onClick={proceed}
          disabled={!result || (matches.length > 0 && mode === 'member_id')}
          variant={matches.length > 0 ? 'secondary' : 'primary'}
        >
          {matches.length > 0 ? 'Continue as a different person' : 'Continue to details'}
        </Button>
      </div>
    </div>
  );
}
