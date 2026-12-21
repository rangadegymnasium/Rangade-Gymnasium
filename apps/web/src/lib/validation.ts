import { z } from 'zod';
import { parseRupeesToMinor } from '@/lib/money';
import { isValidIndianPhone } from '@/lib/phone';
import { getLanguage, translate, translateIn } from '@/lib/i18n/store';
import type { TKey } from '@/lib/i18n/types';

/** Lazy zod message: resolved when the form validates, so it follows the current language. */
const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, msg('validation.date'));
const optionalText = z.string().trim().max(2000).optional().or(z.literal(''));
const optionalEmail = z
  .string()
  .trim()
  .refine((value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), msg('validation.email'))
  .optional()
  .or(z.literal(''));

const rupeesField = (label: 'validation.planPrice' | 'validation.paymentAmount', options?: { allowZero?: boolean }) =>
  z.string().trim().refine((value) => {
    const minor = parseRupeesToMinor(value);
    if (minor === null) return false;
    return options?.allowZero ? minor >= 0 : minor > 0;
  }, { error: () => translate('validation.amount', { label: translate(label) }) });

export const memberFormSchema = z.object({
  full_name: z.string().trim().min(2, msg('validation.memberName')).max(120),
  phone: z.string().trim().refine(isValidIndianPhone, msg('validation.mobile10')),
  email: optionalEmail,
  date_of_birth: dateString.optional().or(z.literal('')),
  address: optionalText,
  emergency_contact_name: z.string().trim().min(2, msg('validation.emergencyName')).max(120),
  emergency_contact_phone: z.string().trim().refine(isValidIndianPhone, msg('validation.emergencyPhone')),
  joined_on: dateString,
  preferred_channel: z.enum(['whatsapp', 'email', 'sms', 'none']),
  notes: optionalText,
  create_login: z.boolean().default(false),
  allow_duplicate: z.boolean().default(false),
});
export type MemberFormValues = z.infer<typeof memberFormSchema>;

export const planFormSchema = z
  .object({
    name: z.string().trim().min(2, msg('validation.planName')).max(80),
    description: z.string().trim().max(500).optional().or(z.literal('')),
    plan_type: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'custom']),
    duration_months: z.coerce.number().int().min(0).max(60),
    duration_days: z.coerce.number().int().min(0).max(730).optional(),
    price_rupees: rupeesField('validation.planPrice'),
    tax_rate_percent: z.coerce.number().min(0).max(28),
    tax_inclusive: z.boolean(),
    freeze_allowed: z.boolean(),
    max_freeze_days: z.coerce.number().int().min(0).max(180),
    grace_days: z.coerce.number().int().min(0).max(60),
    is_active: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.plan_type === 'custom' && !values.duration_days) {
      ctx.addIssue({ code: 'custom', path: ['duration_days'], message: translate('validation.customDays') });
    }
    if (values.plan_type !== 'custom' && values.duration_months < 1) {
      ctx.addIssue({ code: 'custom', path: ['duration_months'], message: translate('validation.durationMonth') });
    }
  });
export type PlanFormValues = z.infer<typeof planFormSchema>;

export const membershipFormSchema = z.object({
  plan_id: z.string().min(1, msg('validation.choosePlan')),
  start_date: dateString,
  due_date: dateString.optional().or(z.literal('')),
  discount_rupees: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || parseRupeesToMinor(value) !== null, msg('validation.discount')),
  notes: optionalText,
  create_invoice: z.boolean().default(true),
});
export type MembershipFormValues = z.infer<typeof membershipFormSchema>;

export const paymentFormSchema = z.object({
  amount_rupees: rupeesField('validation.paymentAmount'),
  mode: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other']),
  reference: z.string().trim().max(120).optional().or(z.literal('')),
  received_at: dateString,
  notes: optionalText,
});
export type PaymentFormValues = z.infer<typeof paymentFormSchema>;

export const healthDeclarationSchema = z.object({
  injuries: z.string().trim().max(1500).optional().or(z.literal('')),
  physical_limitations: z.string().trim().max(1500).optional().or(z.literal('')),
  allergies: z.string().trim().max(1500).optional().or(z.literal('')),
  ongoing_conditions: z.string().trim().max(1500).optional().or(z.literal('')),
  medical_clearance_note: z.string().trim().max(1500).optional().or(z.literal('')),
  emergency_contact_name: z.string().trim().min(2, msg('validation.emergencyName')).max(120),
  emergency_contact_phone: z.string().trim().refine(isValidIndianPhone, msg('validation.emergencyPhone')),
  privacy_acknowledged: z.literal(true, msg('validation.privacyAck')),
});
export type HealthDeclarationFormValues = z.infer<typeof healthDeclarationSchema>;

export const staffFormSchema = z.object({
  full_name: z.string().trim().min(2, msg('validation.staffName')).max(120),
  phone: z.string().trim().refine(isValidIndianPhone, msg('validation.mobile')),
  email: z.string().trim().email(msg('validation.email')),
  designation: z.string().trim().min(2, msg('validation.designation')).max(80),
  joining_date: dateString,
  create_login: z.boolean().default(true),
});
export type StaffFormValues = z.infer<typeof staffFormSchema>;

export const attendanceCorrectionSchema = z.object({
  status: z.enum(['present', 'late', 'half_day', 'absent', 'leave', 'weekly_off']),
  check_in_time: z.string().optional().or(z.literal('')),
  check_out_time: z.string().optional().or(z.literal('')),
  reason: z.string().trim().min(5, msg('validation.correctionReason')).max(500),
});
export type AttendanceCorrectionFormValues = z.infer<typeof attendanceCorrectionSchema>;

export const freezeSchema = z.object({
  freeze_start: dateString,
  freeze_end: dateString,
  reason: z.string().trim().min(5, msg('validation.freezeReason')).max(500),
});
export type FreezeFormValues = z.infer<typeof freezeSchema>;

export const extensionSchema = z
  .object({
    extension_days: z.coerce.number().int().min(1, msg('validation.extensionDays')).max(365),
    amount: rupeesField('validation.paymentAmount'),
    discount: z.string().trim().optional().or(z.literal('')).refine((value) => !value || parseRupeesToMinor(value) !== null, msg('validation.discount')),
    reason: z.string().trim().min(5, msg('validation.extensionReason')).max(500),
  })
  .refine((values) => {
    const amount = parseRupeesToMinor(values.amount);
    const discount = values.discount ? parseRupeesToMinor(values.discount) : 0;
    return amount !== null && discount !== null && discount <= amount;
  }, { path: ['discount'], message: 'Discount cannot be more than the add-on amount' });
export type ExtensionFormValues = z.infer<typeof extensionSchema>;

export const gymSettingsSchema = z.object({
  legal_name: z.string().trim().min(2, msg('validation.legalName')).max(160),
  display_name: z.string().trim().min(2, msg('validation.displayName')).max(120),
  address_line1: z.string().trim().min(2, msg('validation.address')).max(160),
  address_line2: z.string().trim().max(160).optional().or(z.literal('')),
  city: z.string().trim().min(2, msg('validation.city')).max(80),
  state: z.string().trim().min(2, msg('validation.state')).max(80),
  postal_code: z.string().trim().regex(/^\d{6}$/, msg('validation.pinCode')),
  phone: z.string().trim().min(8, msg('validation.contactNumber')).max(20),
  email: z.string().trim().email(msg('validation.email')),
  gst_enabled: z.boolean(),
  gstin: z.string().trim().max(20).optional().or(z.literal('')),
  gst_rate_percent: z.coerce.number().min(0).max(28),
  invoice_prefix: z.string().trim().min(2).max(10),
  expiring_soon_days: z.coerce.number().int().min(1).max(30),
  invoice_due_days: z.coerce.number().int().min(0).max(60),
  support_phone: z.string().trim().max(20).optional().or(z.literal('')),
  support_email: optionalEmail,
  attendance_late_after: z.string().regex(/^\d{2}:\d{2}$/, msg('validation.time')),
  attendance_half_day_hours: z.coerce.number().min(1).max(12),
  weekly_off_day: z.coerce.number().int().min(0).max(6),
  split_shifts_enabled: z.boolean(),
});
export type GymSettingsFormValues = z.infer<typeof gymSettingsSchema>;

export const templateFormSchema = z.object({
  subject: z.string().trim().max(160).optional().or(z.literal('')),
  body: z.string().trim().min(20, msg('validation.messageShort')).max(4000),
  provider_template_name: z.string().trim().max(120).optional().or(z.literal('')),
  is_active: z.boolean(),
});
export type TemplateFormValues = z.infer<typeof templateFormSchema>;

export const reminderRuleSchema = z.object({
  offset_days: z.coerce.number().int().min(-60).max(60),
  channel_whatsapp: z.boolean(),
  channel_email: z.boolean(),
  enabled: z.boolean(),
  send_time: z.string().regex(/^\d{2}:\d{2}$/, msg('validation.time')),
});
export type ReminderRuleFormValues = z.infer<typeof reminderRuleSchema>;

export const loginSchema = z.object({
  email: z.string().trim().email(msg('validation.email')),
  password: z.string().min(8, msg('validation.passwordMin8')),
});
export type LoginFormValues = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email(msg('validation.email')),
});

export const resetPasswordSchema = z
  .object({
    password: z.string().min(8, msg('validation.passwordUse8')),
    confirm_password: z.string(),
  })
  .refine((values) => values.password === values.confirm_password, {
    error: () => translate('validation.passwordsMismatch'),
    path: ['confirm_password'],
  });

export const memberProfileSchema = z.object({
  email: optionalEmail,
  address: optionalText,
  emergency_contact_name: z.string().trim().min(2, msg('validation.emergencyName')).max(120),
  emergency_contact_phone: z.string().trim().refine(isValidIndianPhone, msg('validation.emergencyPhone')),
  preferred_channel: z.enum(['whatsapp', 'email', 'sms', 'none']),
});

export const supportRequestSchema = z.object({
  subject: z.string().trim().min(3, msg('validation.subject')).max(120),
  message: z.string().trim().min(10, msg('validation.tellMore')).max(1000),
});
export type SupportRequestValues = z.infer<typeof supportRequestSchema>;

export const notificationPreferencesSchema = z.object({
  whatsapp_enabled: z.boolean(),
  email_enabled: z.boolean(),
  payment_reminders: z.boolean(),
  service_updates: z.boolean(),
  rejoining_marketing: z.boolean(),
});

export function zodErrorMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues[0]?.message ?? translate('common.error.checkForm');
  }
  if (error instanceof Error) return error.message;
  return translate('common.error.generic');
}
