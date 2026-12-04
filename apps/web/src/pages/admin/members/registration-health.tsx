import type React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { HeartPulse, Lock } from 'lucide-react';
import { healthDeclarationSchema } from '@/lib/validation';
import { Button, Card, Checkbox, Fieldset, Input, Notice, Textarea } from '@/components/ui';
import { HEALTH_NOTICE_VERSION } from './shared';

const healthStepSchema = healthDeclarationSchema.extend({
  privacy_acknowledged: z.boolean().refine((v) => v, 'The member must acknowledge the health notice before it is saved'),
  escalate: z.boolean(),
  escalate_reason: z.string().trim().max(300, 'Keep the reason under 300 characters').refine((v) => v === '' || v.length >= 5, 'Use at least 5 characters, or leave it blank').optional(),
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
        <Notice tone="info" icon={<Lock />} title="Health declaration is restricted">
          Your account does not include the health-access permission. The member can complete the declaration from the member app, or the owner can record it from the member’s Health tab.
        </Notice>
        <div className="flex flex-wrap justify-between gap-3">
          {onBack ? <Button variant="ghost" onClick={onBack}>Back</Button> : <span />}
          <Button onClick={onSkip}>Continue to plan</Button>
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
            <h2 id="health-title" className="font-display text-lg font-semibold">Health and safety declaration</h2>
            <p className="text-xs tabular text-muted">Notice version {HEALTH_NOTICE_VERSION}</p>
          </div>
        </div>
        <div className="mt-4 space-y-2 rounded-2xl bg-surface-sunken p-4 text-sm leading-relaxed">
          <p>We ask only what helps us keep the member safe while training. Every field is optional — the member may leave any of them blank.</p>
          <p>Only the owner and specifically authorised staff can see these answers, and each view is recorded. They never appear on attendance screens, invoices or messages.</p>
          <p>The gym does not diagnose or give medical advice. If unsure, the member should consult a doctor before training.</p>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Textarea label="Relevant injuries" optional rows={2} {...register('injuries')} error={errors.injuries?.message} />
          <Textarea label="Physical limitations" optional rows={2} {...register('physical_limitations')} error={errors.physical_limitations?.message} />
          <Textarea label="Allergies" optional rows={2} {...register('allergies')} error={errors.allergies?.message} />
          <Textarea label="Ongoing conditions the member chooses to share" optional rows={2} {...register('ongoing_conditions')} error={errors.ongoing_conditions?.message} />
          <Textarea label="Doctor or medical clearance note" optional rows={2} containerClassName="sm:col-span-2" {...register('medical_clearance_note')} error={errors.medical_clearance_note?.message} />
        </div>
      </Card>

      <Card as="section">
        <Fieldset legend="Emergency contact for this declaration">
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Contact name" required {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
            <Input label="Contact mobile" required type="tel" inputMode="numeric" className="tabular" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
          </div>
        </Fieldset>
      </Card>

      <Card as="section" className="space-y-2">
        {disclosed && (
          <Notice tone="warn" title="Something was disclosed">
            Injuries, limitations and ongoing conditions are flagged for owner review automatically when saved. Add a note below if something needs particular attention. Do not advise the member yourself.
          </Notice>
        )}
        <Checkbox
          label="Flag for owner review before training starts"
          description="Marks this declaration as needing owner review. The flag stays inside the restricted health record."
          {...register('escalate')}
        />
        {watch('escalate') && (
          <Textarea
            label="Why does the owner need to review it?"
            optional
            rows={2}
            hint="Shown only to people with health access. Leave blank to use a standard note."
            {...register('escalate_reason')}
            error={errors.escalate_reason?.message}
          />
        )}
        <Checkbox
          required
          label="The member has read the notice above and confirms the information is accurate"
          {...register('privacy_acknowledged')}
          error={errors.privacy_acknowledged?.message}
        />
      </Card>

      {error}

      <div className="flex flex-col-reverse justify-between gap-3 sm:flex-row">
        <Button variant="ghost" onClick={onSkip} disabled={saving}>Member will complete it later</Button>
        <Button type="submit" loading={saving} loadingText="Saving…">Save declaration and continue</Button>
      </div>
    </form>
  );
}
