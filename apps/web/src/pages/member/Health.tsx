import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileClock, HeartPulse, Lock, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { displayPhone } from '@/lib/phone';
import { healthDeclarationSchema, type HealthDeclarationFormValues } from '@/lib/validation';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import {
  Button,
  Card,
  Checkbox,
  Chip,
  EmptyState,
  ErrorState,
  Fieldset,
  Input,
  Notice,
  PageHeader,
  PermissionDenied,
  SectionHeader,
  Skeleton,
  Textarea,
  cn,
  toast,
} from '@/components/ui';
import type { HealthDeclaration } from '@/types/domain';
import { memberKeys, usePortalSummary } from './shared';

const fields = [
  { name: 'injuries', label: 'Injuries', hint: 'Recent or recurring injuries, e.g. knee ligament, lower back.' },
  { name: 'physical_limitations', label: 'Physical limitations', hint: 'Movements you have been told to avoid.' },
  { name: 'allergies', label: 'Allergies', hint: 'Only if relevant to training, e.g. bee stings, latex.' },
  { name: 'ongoing_conditions', label: 'Ongoing conditions', hint: 'e.g. asthma, diabetes, blood pressure.' },
  { name: 'medical_clearance_note', label: 'Doctor’s clearance note', hint: 'If your doctor has given advice about exercise.' },
] as const;

function defaults(current: HealthDeclaration | null, fallback: { name: string; phone: string }): HealthDeclarationFormValues {
  return {
    injuries: current?.injuries ?? '',
    physical_limitations: current?.physical_limitations ?? '',
    allergies: current?.allergies ?? '',
    ongoing_conditions: current?.ongoing_conditions ?? '',
    medical_clearance_note: current?.medical_clearance_note ?? '',
    emergency_contact_name: current?.emergency_contact_name ?? fallback.name,
    emergency_contact_phone: current?.emergency_contact_phone ?? fallback.phone,
    // Re-acknowledge on every new version.
    privacy_acknowledged: false as unknown as true,
  };
}

export default function MemberHealth() {
  const summary = usePortalSummary();
  const memberId = summary.data?.member.id;
  const history = useQuery({
    queryKey: memberKeys.health(memberId ?? ''),
    queryFn: () => api.health.list(memberId as string),
    enabled: Boolean(memberId),
    // Restricted data: keep in memory only briefly and never reuse stale copies (TSD 13.3).
    gcTime: 0,
    staleTime: 0,
  });

  const header = <PageHeader title="Health declaration" description="Private · only you and authorised gym staff can see this" />;

  if (summary.isPending || (memberId && history.isPending)) {
    return (
      <>
        {header}
        <div role="status" aria-label="Loading declaration" className="space-y-4">
          <Skeleton className="h-40 rounded-[28px]" />
          <Skeleton className="h-96 rounded-[28px]" />
        </div>
      </>
    );
  }
  const error = summary.error ?? history.error;
  if (error) {
    return (
      <>
        {header}
        {isApiError(error) && error.code === 'FORBIDDEN' ? (
          <PermissionDenied description="Your health declaration can only be opened from your own account." />
        ) : (
          <ErrorState error={error} title="We couldn’t load your declaration" onRetry={() => { void summary.refetch(); void history.refetch(); }} />
        )}
      </>
    );
  }

  const versions = [...(history.data ?? [])].sort((a, b) => b.version - a.version);
  const current = versions.find((v) => v.is_current) ?? versions[0] ?? null;
  const member = summary.data!.member;

  return (
    <div className="space-y-6">
      {header}
      {/* lg+: the form on the left, privacy notice and version history beside it. */}
      <div className="space-y-6 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-6 lg:space-y-0">
        <div className="min-w-0 space-y-6 lg:order-2">
          <PrivacyNotice />
          {current ? <CurrentVersion declaration={current} /> : null}
        </div>
        <div className="min-w-0 lg:order-1 lg:row-span-2">
          <DeclarationForm memberId={member.id} current={current} fallback={{ name: member.emergency_contact_name, phone: member.emergency_contact_phone }} />
        </div>
        <div className="min-w-0 lg:order-3">
          <VersionHistory versions={versions} />
        </div>
      </div>
    </div>
  );
}

function PrivacyNotice() {
  return (
    <section aria-labelledby="health-notice" className="relative overflow-hidden rounded-[28px] border border-teal/25 bg-teal/10 p-5">
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-teal/20 text-info-fg"><ShieldCheck className="size-6" /></span>
        <div className="min-w-0 text-sm">
          <h2 id="health-notice" className="font-display text-lg font-semibold">Why we ask</h2>
          <p className="mt-1 text-muted">So trainers can keep you safe. Share only what is relevant to exercise — every field is optional.</p>
          <ul className="mt-3 space-y-1.5 text-muted">
            <li className="flex gap-2"><Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-info-fg" /> Seen only by the owner and specifically authorised staff. Each view is logged.</li>
            <li className="flex gap-2"><Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-info-fg" /> Never shown in messages, invoices, attendance or your home screen.</li>
            <li className="flex gap-2"><Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-info-fg" /> You can update it any time, or ask for correction or deletion from Profile → Privacy &amp; data.</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

function CurrentVersion({ declaration: d }: { declaration: HealthDeclaration }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[24px] border border-white/5 bg-surface p-4">
      <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-mint/20 text-positive-fg"><HeartPulse className="size-6" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Current declaration · version <span className="tabular">{d.version}</span></p>
        <p className="text-xs text-muted">Submitted <span className="tabular">{formatDateTime(d.submitted_at)}</span></p>
      </div>
      {d.privacy_acknowledged && <Chip tone="positive">Acknowledged</Chip>}
    </div>
  );
}

function DeclarationForm({ memberId, current, fallback }: { memberId: string; current: HealthDeclaration | null; fallback: { name: string; phone: string } }) {
  const qc = useQueryClient();
  const once = useSingleFlight();
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useForm<HealthDeclarationFormValues>({
    resolver: zodResolver(healthDeclarationSchema),
    defaultValues: defaults(current, fallback),
  });
  const currentId = current?.id;
  useEffect(() => {
    reset(defaults(current, fallback));
    // Reset only when a new version arrives.
  }, [currentId, reset]);

  const submit = useMutation({
    mutationFn: (v: HealthDeclarationFormValues) =>
      api.health.submit(memberId, {
        injuries: v.injuries?.trim() || undefined,
        physical_limitations: v.physical_limitations?.trim() || undefined,
        allergies: v.allergies?.trim() || undefined,
        ongoing_conditions: v.ongoing_conditions?.trim() || undefined,
        medical_clearance_note: v.medical_clearance_note?.trim() || undefined,
        emergency_contact_name: v.emergency_contact_name.trim(),
        emergency_contact_phone: v.emergency_contact_phone.trim(),
        privacy_acknowledged: v.privacy_acknowledged,
      }),
    meta: { silentError: true },
    onSuccess: (saved) => {
      toast.success(`Declaration saved as version ${saved.version}`, { description: 'Your previous version is kept in the history.' });
      void qc.invalidateQueries({ queryKey: memberKeys.health(memberId) });
    },
  });

  return (
    <section aria-labelledby="declare-heading">
      <SectionHeader
        title={<span id="declare-heading">{current ? 'Update your declaration' : 'Your declaration'}</span>}
        description={current ? 'Saving creates a new version. Earlier versions stay in your history.' : 'Leave anything blank that doesn’t apply.'}
      />
      <Card className="rounded-[28px] border-white/5">
        <form noValidate onSubmit={handleSubmit((v) => once(() => submit.mutateAsync(v)))} className="space-y-5">
          <Fieldset legend="Health and safety" description="All optional.">
            {fields.map((f) => (
              <Textarea key={f.name} label={f.label} optional rows={2} hint={f.hint} {...register(f.name)} error={errors[f.name]?.message} />
            ))}
          </Fieldset>
          <Fieldset legend="Emergency contact" description="Who we should call if you need help at the gym.">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Name" required autoComplete="off" {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
              <Input label="Mobile" required type="tel" inputMode="tel" autoComplete="off" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
            </div>
          </Fieldset>
          <div className="rounded-2xl bg-surface-sunken px-4 py-1">
            <Checkbox
              label="I confirm this information is accurate and I agree to the gym using it for my safety as described above."
              required
              {...register('privacy_acknowledged')}
              error={errors.privacy_acknowledged?.message}
            />
          </div>
          {submit.isError && <Notice tone="danger" title="Not saved">{userMessageForError(submit.error)} Nothing was recorded — please try again.</Notice>}
          <Button type="submit" size="lg" fullWidth loading={submit.isPending} loadingText="Saving…" disabled={Boolean(current) && !isDirty}>
            {current ? 'Save new version' : 'Submit declaration'}
          </Button>
        </form>
      </Card>
    </section>
  );
}

function VersionHistory({ versions }: { versions: HealthDeclaration[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <section aria-labelledby="history-heading">
      <SectionHeader title={<span id="history-heading">Version history</span>} />
      {versions.length === 0 ? (
        <EmptyState compact icon={<FileClock />} title="No declarations yet" description="Each time you submit, a dated version is kept here." className="rounded-[28px] border border-dashed border-line" />
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-[28px] border border-white/5 bg-surface">
          {versions.map((v) => {
            const expanded = openId === v.id;
            return (
              <li key={v.id}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={`hv-${v.id}`}
                  onClick={() => setOpenId(expanded ? null : v.id)}
                  className="focus-ring flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-raised"
                >
                  <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-raised font-display text-sm font-bold tabular">v{v.version}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold">Version {v.version}{v.is_current && <span className="ml-2 align-middle"><Chip tone="positive">Current</Chip></span>}</span>
                    <span className="block text-xs text-muted tabular">{formatDateTime(v.submitted_at)} · notice {v.acknowledgement_version}</span>
                  </span>
                  <ChevronDown aria-hidden className={cn('size-4 shrink-0 text-subtle transition-transform', expanded && 'rotate-180')} />
                </button>
                {expanded && (
                  <dl id={`hv-${v.id}`} className="grid gap-2 px-4 pb-4 text-sm">
                    {fields.map((f) => (
                      <div key={f.name} className="rounded-xl bg-surface-sunken px-3 py-2">
                        <dt className="text-xs text-muted">{f.label}</dt>
                        <dd className="whitespace-pre-wrap">{v[f.name] || <span className="text-subtle">Not provided</span>}</dd>
                      </div>
                    ))}
                    <div className="rounded-xl bg-surface-sunken px-3 py-2">
                      <dt className="text-xs text-muted">Emergency contact</dt>
                      <dd>{v.emergency_contact_name} · <span className="tabular">{displayPhone(v.emergency_contact_phone)}</span></dd>
                    </div>
                    <p className="text-xs text-muted">{v.privacy_acknowledged ? 'Privacy notice acknowledged.' : 'Privacy notice not acknowledged.'}</p>
                  </dl>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
