import type React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { HeartPulse, Lock } from 'lucide-react';
import { healthDeclarationSchema } from '@/lib/validation';
import { Button, Card, Checkbox, Fieldset, Input, Notice, Textarea } from '@/components/ui';
import { HEALTH_NOTICE_VERSION } from './shared';
import { translate, useT } from '@/lib/i18n';

const healthStepSchema = healthDeclarationSchema.extend({
  privacy_acknowledged: z.boolean().refine((v) => v, { error: () => translate('adminMembers.healthStep.acknowledgeRequired') }),
  escalate: z.boolean(),
  escalate_reason: z.string().trim().max(300, { error: () => translate('adminMembers.healthStep.reasonMax') }).refine((v) => v === '' || v.length >= 5, { error: () => translate('adminMembers.healthStep.reasonMin') }).optional(),
});
export type HealthStepValues = z.infer<typeof healthStepSchema>;

/**
 * Step 4 — health & safety declaration (SOP 3.2, PRD 6.2). All health fields are optional.
 * The app never gives medical advice; higher-risk or unclear disclosures are flagged for the owner to review.
 */
export function HealthStep({
  canEnter,
  emergency,
  onBack,
  onSubmit,
  onSkip,
  saving,
  error,
}: {
  /** Whether the signed-in user holds the health-access permission. */
  canEnter: boolean;
  emergency: { name: string; phone: string };
  onBack?: () => void;
  onSubmit: (values: HealthStepValues) => void;
  onSkip: () => void;
  saving: boolean;
  error?: React.ReactNode;
}) {
  const t = useT();
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<HealthStepValues>({
    resolver: zodResolver(healthStepSchema),
    defaultValues: {
      injuries: '',
      physical_limitations: '',
      allergies: '',
      ongoing_conditions: '',
      medical_clearance_note: '',
      emergency_contact_name: emergency.name,
      emergency_contact_phone: emergency.phone,
      privacy_acknowledged: false,
      escalate: false,
      escalate_reason: '',
    },
  });
  const disclosed = Boolean(watch('injuries') || watch('physical_limitations') || watch('ongoing_conditions'));

  if (!canEnter) {
    return (
      <div className="space-y-5">
        <Notice tone="info" icon={<Lock />} title={t('adminMembers.healthStep.restrictedTitle')}>
          {t('adminMembers.healthStep.restrictedBody')}
        </Notice>
        <div className="flex flex-wrap justify-between gap-3">
          {onBack ? <Button variant="ghost" onClick={onBack}>{t('common.back')}</Button> : <span />}
          <Button onClick={onSkip}>{t('adminMembers.healthStep.continuePlan')}</Button>
        </div>
      </div>
    );
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-5">
      <Card as="section" aria-labelledby="health-title">
        <div className="flex items-start gap-3">
          <HeartPulse aria-hidden className="mt-0.5 size-6 shrink-0 text-danger-fg" />
          <div className="min-w-0">
            <h2 id="health-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.healthStep.title')}</h2>
            <p className="text-xs tabular text-muted">{t('adminMembers.healthStep.noticeVersion', { version: HEALTH_NOTICE_VERSION })}</p>
          </div>
        </div>
        <div className="mt-4 space-y-2 rounded-2xl bg-surface-sunken p-4 text-sm leading-relaxed">
          <p>{t('adminMembers.healthStep.intro1')}</p>
          <p>{t('adminMembers.healthStep.intro2')}</p>
          <p>{t('adminMembers.healthStep.intro3')}</p>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Textarea label={t('adminMembers.healthStep.injuries')} optional rows={2} {...register('injuries')} error={errors.injuries?.message} />
          <Textarea label={t('adminMembers.healthStep.limitations')} optional rows={2} {...register('physical_limitations')} error={errors.physical_limitations?.message} />
          <Textarea label={t('adminMembers.healthStep.allergies')} optional rows={2} {...register('allergies')} error={errors.allergies?.message} />
          <Textarea label={t('adminMembers.healthStep.conditions')} optional rows={2} {...register('ongoing_conditions')} error={errors.ongoing_conditions?.message} />
          <Textarea label={t('adminMembers.healthStep.clearance')} optional rows={2} containerClassName="sm:col-span-2" {...register('medical_clearance_note')} error={errors.medical_clearance_note?.message} />
        </div>
      </Card>

      <Card as="section">
        <Fieldset legend={t('adminMembers.healthStep.emergencyLegend')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label={t('adminMembers.profileForm.contactName')} required {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
            <Input label={t('adminMembers.profileForm.contactMobile')} required type="tel" inputMode="numeric" className="tabular" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
          </div>
        </Fieldset>
      </Card>

      <Card as="section" className="space-y-2">
        {disclosed && (
          <Notice tone="warn" title={t('adminMembers.healthStep.disclosedTitle')}>
            {t('adminMembers.healthStep.disclosedBody')}
          </Notice>
        )}
        <Checkbox
          label={t('adminMembers.healthStep.escalate')}
          description={t('adminMembers.healthStep.escalateHint')}
          {...register('escalate')}
        />
        {watch('escalate') && (
          <Textarea
            label={t('adminMembers.healthStep.escalateReason')}
            optional
            rows={2}
            hint={t('adminMembers.healthStep.escalateReasonHint')}
            {...register('escalate_reason')}
            error={errors.escalate_reason?.message}
          />
        )}
        <Checkbox
          required
          label={t('adminMembers.healthStep.confirm')}
          {...register('privacy_acknowledged')}
          error={errors.privacy_acknowledged?.message}
        />
      </Card>

      {error}

      <div className="flex flex-col-reverse justify-between gap-3 sm:flex-row">
        <Button variant="ghost" onClick={onSkip} disabled={saving}>{t('adminMembers.healthStep.later')}</Button>
        <Button type="submit" loading={saving} loadingText={t('common.saving')}>{t('adminMembers.healthStep.submit')}</Button>
      </div>
    </form>
  );
}
