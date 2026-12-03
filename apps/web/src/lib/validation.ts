import { z } from 'zod';
import { parseRupeesToMinor } from '@/lib/money';
import { isValidIndianPhone } from '@/lib/phone';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');
const optionalText = z.string().trim().max(2000).optional().or(z.literal(''));
const optionalEmail = z
  .string()
  .trim()
  .refine((value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'Enter a valid email address')
  .optional()
  .or(z.literal(''));

const rupeesField = (label: string, options?: { allowZero?: boolean }) =>
  z.string().trim().refine((value) => {
    const minor = parseRupeesToMinor(value);
    if (minor === null) return false;
    return options?.allowZero ? minor >= 0 : minor > 0;
  }, `${label} must be a valid amount`);

export const memberFormSchema = z.object({
  full_name: z.string().trim().min(2, 'Enter the member’s full name').max(120),
  phone: z.string().trim().refine(isValidIndianPhone, 'Enter a valid 10-digit Indian mobile number'),
  email: optionalEmail,
  date_of_birth: dateString.optional().or(z.literal('')),
  address: optionalText,
  emergency_contact_name: z.string().trim().min(2, 'Enter an emergency contact name').max(120),
  emergency_contact_phone: z.string().trim().refine(isValidIndianPhone, 'Enter a valid emergency contact number'),
  joined_on: dateString,
  preferred_channel: z.enum(['whatsapp', 'email', 'sms', 'none']),
  notes: optionalText,
  create_login: z.boolean().default(false),
  allow_duplicate: z.boolean().default(false),
});
export type MemberFormValues = z.infer<typeof memberFormSchema>;

export const planFormSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter a plan name').max(80),
    description: z.string().trim().max(500).optional().or(z.literal('')),
    plan_type: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'custom']),
    duration_months: z.coerce.number().int().min(0).max(60),
    duration_days: z.coerce.number().int().min(0).max(730).optional(),
    price_rupees: rupeesField('Plan price'),
    tax_rate_percent: z.coerce.number().min(0).max(28),
    tax_inclusive: z.boolean(),
    freeze_allowed: z.boolean(),
    max_freeze_days: z.coerce.number().int().min(0).max(180),
    grace_days: z.coerce.number().int().min(0).max(60),
    is_active: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.plan_type === 'custom' && !values.duration_days) {
      ctx.addIssue({ code: 'custom', path: ['duration_days'], message: 'Enter the custom duration in days' });
    }
    if (values.plan_type !== 'custom' && values.duration_months < 1) {
      ctx.addIssue({ code: 'custom', path: ['duration_months'], message: 'Duration must be at least one month' });
    }
  });
export type PlanFormValues = z.infer<typeof planFormSchema>;

export const membershipFormSchema = z.object({
  plan_id: z.string().min(1, 'Choose a membership plan'),
  start_date: dateString,
  due_date: dateString.optional().or(z.literal('')),
  discount_rupees: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || parseRupeesToMinor(value) !== null, 'Enter a valid discount'),
  notes: optionalText,
  create_invoice: z.boolean().default(true),
});
export type MembershipFormValues = z.infer<typeof membershipFormSchema>;

export const paymentFormSchema = z.object({
  amount_rupees: rupeesField('Payment amount'),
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
  emergency_contact_name: z.string().trim().min(2, 'Enter an emergency contact name').max(120),
  emergency_contact_phone: z.string().trim().refine(isValidIndianPhone, 'Enter a valid emergency contact number'),
  privacy_acknowledged: z.literal(true, { message: 'Please acknowledge the privacy notice' }),
});
export type HealthDeclarationFormValues = z.infer<typeof healthDeclarationSchema>;

export const staffFormSchema = z.object({
  full_name: z.string().trim().min(2, 'Enter the staff member’s name').max(120),
  phone: z.string().trim().refine(isValidIndianPhone, 'Enter a valid mobile number'),
  email: z.string().trim().email('Enter a valid email address'),
  designation: z.string().trim().min(2, 'Enter a designation').max(80),
  joining_date: dateString,
  create_login: z.boolean().default(true),
});
export type StaffFormValues = z.infer<typeof staffFormSchema>;

export const attendanceCorrectionSchema = z.object({
  status: z.enum(['present', 'late', 'half_day', 'absent', 'leave', 'weekly_off']),
  check_in_time: z.string().optional().or(z.literal('')),
  check_out_time: z.string().optional().or(z.literal('')),
  reason: z.string().trim().min(5, 'A reason is required for every attendance correction').max(500),
});
export type AttendanceCorrectionFormValues = z.infer<typeof attendanceCorrectionSchema>;

export const freezeSchema = z.object({
  freeze_start: dateString,
  freeze_end: dateString,
  reason: z.string().trim().min(5, 'Enter a reason for the freeze').max(500),
});
export type FreezeFormValues = z.infer<typeof freezeSchema>;

export const extensionSchema = z.object({
  extension_days: z.coerce.number().int().min(1, 'Enter at least one day').max(365),
  reason: z.string().trim().min(5, 'Enter a reason for the extension').max(500),
});
export type ExtensionFormValues = z.infer<typeof extensionSchema>;

export const gymSettingsSchema = z.object({
  legal_name: z.string().trim().min(2, 'Enter the legal business name').max(160),
  display_name: z.string().trim().min(2, 'Enter the gym display name').max(120),
  address_line1: z.string().trim().min(2, 'Enter the address').max(160),
  address_line2: z.string().trim().max(160).optional().or(z.literal('')),
  city: z.string().trim().min(2, 'Enter the city').max(80),
  state: z.string().trim().min(2, 'Enter the state').max(80),
  postal_code: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit PIN code'),
  phone: z.string().trim().min(8, 'Enter a contact number').max(20),
  email: z.string().trim().email('Enter a valid email address'),
  gst_enabled: z.boolean(),
  gstin: z.string().trim().max(20).optional().or(z.literal('')),
  gst_rate_percent: z.coerce.number().min(0).max(28),
  invoice_prefix: z.string().trim().min(2).max(10),
  expiring_soon_days: z.coerce.number().int().min(1).max(30),
  invoice_due_days: z.coerce.number().int().min(0).max(60),
  support_phone: z.string().trim().max(20).optional().or(z.literal('')),
  support_email: optionalEmail,
  attendance_late_after: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM'),
  attendance_half_day_hours: z.coerce.number().min(1).max(12),
  weekly_off_day: z.coerce.number().int().min(0).max(6),
  split_shifts_enabled: z.boolean(),
});
export type GymSettingsFormValues = z.infer<typeof gymSettingsSchema>;

export const templateFormSchema = z.object({
  subject: z.string().trim().max(160).optional().or(z.literal('')),
  body: z.string().trim().min(20, 'Message body is too short').max(4000),
  provider_template_name: z.string().trim().max(120).optional().or(z.literal('')),
  is_active: z.boolean(),
});
export type TemplateFormValues = z.infer<typeof templateFormSchema>;

export const reminderRuleSchema = z.object({
  offset_days: z.coerce.number().int().min(-60).max(60),
  channel_whatsapp: z.boolean(),
  channel_email: z.boolean(),
  enabled: z.boolean(),
  send_time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM'),
});
export type ReminderRuleFormValues = z.infer<typeof reminderRuleSchema>;

export const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});
export type LoginFormValues = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

export const resetPasswordSchema = z
  .object({
    password: z.string().min(8, 'Use at least 8 characters'),
    confirm_password: z.string(),
  })
  .refine((values) => values.password === values.confirm_password, {
    message: 'Passwords do not match',
    path: ['confirm_password'],
  });

export const memberProfileSchema = z.object({
  email: optionalEmail,
  address: optionalText,
  emergency_contact_name: z.string().trim().min(2, 'Enter an emergency contact name').max(120),
  emergency_contact_phone: z.string().trim().refine(isValidIndianPhone, 'Enter a valid emergency contact number'),
  preferred_channel: z.enum(['whatsapp', 'email', 'sms', 'none']),
});

export const supportRequestSchema = z.object({
  subject: z.string().trim().min(3, 'Enter a subject').max(120),
  message: z.string().trim().min(10, 'Tell us a little more').max(1000),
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
    return error.issues[0]?.message ?? 'Please check the form.';
  }
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}
