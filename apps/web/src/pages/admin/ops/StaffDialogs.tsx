import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isValidIndianPhone } from '@/lib/phone';
import { gymToday } from '@/lib/dates';
import { Button, ConfirmDialog, DateInput, Dialog, Input, Notice, RadioGroup, notify } from '@/components/ui';
import { isMobileLoginEmail, loginEmailForMobile, normaliseMobile, passwordProblem } from '@/lib/login-id';
import type { AccountStatus, RolePermissions, StaffProfile } from '@/types/domain';
import { errorText } from '../finance/shared';
import { translate, useT } from '@/lib/i18n';
import type { TFunction, TKey } from '@/lib/i18n';
import { CredentialsHandover, LoginPasswordDialog, LoginPasswordField, loginIdForPhone } from './LoginCredentials';

/** Message key of each permission's label: `t(PERMISSION_LABEL[key])`. */
export const PERMISSION_LABEL = {
  health_access: 'adminOps.staff.permission.health_access',
  export_reports: 'adminOps.staff.permission.export_reports',
  manage_payments: 'adminOps.staff.permission.manage_payments',
  reverse_payments: 'adminOps.staff.permission.reverse_payments',
  manage_staff: 'adminOps.staff.permission.manage_staff',
  manage_settings: 'adminOps.staff.permission.manage_settings',
  manage_roles: 'adminOps.staff.permission.manage_roles',
  manage_coupons: 'adminOps.staff.permission.manage_coupons',
  send_whatsapp: 'adminOps.staff.permission.send_whatsapp',
  import_data: 'adminOps.staff.permission.import_data',
  verify_upi_payments: 'adminOps.staff.permission.verify_upi_payments',
  manage_timetable: 'adminOps.staff.permission.manage_timetable',
} as const satisfies Record<keyof RolePermissions, TKey>;

/** Effective health access: staff.list returns it resolved (admins default to true). */
export function hasHealthAccess(staff: StaffProfile): boolean | undefined {
  return staff.health_access ?? staff.permissions?.health_access;
}

/** Permissions switched on for this login (health access shown separately). */
export function grantedPermissions(staff: StaffProfile): Array<keyof RolePermissions> {
  const perms = staff.permissions ?? {};
  return (Object.keys(PERMISSION_LABEL) as Array<keyof RolePermissions>).filter((k) => k !== 'health_access' && perms[k] === true
    // UPI verification is admin-only on the server (upi_can_verify), so a staff flag would be meaningless.
    && !(k === 'verify_upi_payments' && staff.role !== 'admin'));
}

export function invalidateStaffData(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['staff', 'attendance', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
}

const staffSchema = z.object({
  full_name: z.string().trim().min(2, { error: () => translate('validation.staffName') }).max(120),
  phone: z.string().trim().refine(isValidIndianPhone, { error: () => translate('adminOps.staff.form.mobileInvalid') }),
  email: z.string().trim().email({ error: () => translate('validation.email') }).or(z.literal('')),
  designation: z.string().trim().min(2, { error: () => translate('adminOps.staff.form.designationRequired') }).max(80),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: () => translate('adminOps.staff.form.joiningDateRequired') }),
  /** Login password (create only): login ID = the staff mobile number. */
  password: z.string(),
});
type StaffForm = z.infer<typeof staffSchema>;

const createStaffSchema = staffSchema.superRefine((v, ctx) => {
  const problem = passwordProblem(v.password);
  if (problem) ctx.addIssue({ code: 'custom', path: ['password'], message: problem });
});

/**
 * Staff email is optional (sign-in uses the mobile number). The staff record still needs a unique email, so a blank
 * one is stored as the internal, undeliverable mobile-login address (lib/login-id.ts), which the UI never shows.
 */
function staffEmail(email: string, phone: string, existing?: string): string {
  if (email.trim()) return email.trim();
  if (existing && isMobileLoginEmail(existing)) return existing;
  const mobile = normaliseMobile(phone);
  return mobile ? loginEmailForMobile(mobile) : '';
}

/** Staff email to show people: blank for the internal mobile-login address. */
export function visibleStaffEmail(email: string | null | undefined): string {
  return email && !isMobileLoginEmail(email) ? email : '';
}

export function StaffFormDialog({ staff, onClose }: { staff: StaffProfile | null; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [created, setCreated] = useState<{ name: string; phone: string; password: string } | null>(null);
  const { register, handleSubmit, control, formState: { errors } } = useForm<StaffForm>({
    resolver: zodResolver(staff ? staffSchema : createStaffSchema),
    defaultValues: {
      full_name: staff?.full_name ?? '',
      phone: staff?.phone ?? '',
      email: visibleStaffEmail(staff?.email),
      designation: staff?.designation ?? '',
      joining_date: staff?.joining_date ?? gymToday(),
      password: '',
    },
    mode: 'onTouched',
  });
  const save = useMutation({
    mutationFn: (v: StaffForm) => {
      const { password, ...rest } = v;
      const input = { ...rest, email: staffEmail(rest.email, rest.phone, staff?.email) };
      // Every staff member gets a login: their mobile number + the password set here.
      return staff ? api.staff.update(staff.id, input) : api.staff.create({ ...input, create_login: true, password });
    },
    meta: { silentError: true },
    onSuccess: (s, v) => {
      invalidateStaffData(qc);
      if (staff) {
        notify.success(t('adminOps.staff.form.profileSaved'), s.staff_code);
        onClose();
        return;
      }
      notify.success(t('adminOps.staff.form.added'), t('adminOps.staff.form.addedHint', { id: loginIdForPhone(v.phone) }));
      setCreated({ name: s.full_name, phone: v.phone, password: v.password });
    },
  });
  if (created) {
    return (
      <Dialog
        open
        onOpenChange={(o) => { if (!o) onClose(); }}
        title={t('adminOps.staff.form.added')}
        size="lg"
        footer={<Button onClick={onClose}>{t('adminOps.done')}</Button>}
      >
        <CredentialsHandover name={created.name} loginId={loginIdForPhone(created.phone)} password={created.password} />
        <p className="mt-3 text-sm text-muted">{t('adminOps.staff.form.cannotChangeOwn')}</p>
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={staff ? t('adminOps.staff.editName', { name: staff.full_name }) : t('adminOps.staff.form.addTitle')}
      description={staff ? <span className="tabular">{t('adminOps.staff.form.staffId', { code: staff.staff_code })}</span> : t('adminOps.staff.form.autoId')}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="staff-form" loading={save.isPending}>{staff ? t('adminOps.saveChanges') : t('adminOps.staff.form.addTitle')}</Button>
        </>
      }
    >
      <form id="staff-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminOps.staff.form.fullName')} required autoComplete="off" {...register('full_name')} error={errors.full_name?.message} />
          <Input
            label={t('adminOps.staff.form.mobileNumber')}
            required
            type="tel"
            inputMode="numeric"
            {...register('phone')}
            error={errors.phone?.message}
            hint={staff ? t('adminOps.staff.form.mobileHintEdit') : t('adminOps.staff.form.mobileHintNew')}
          />
          <Input label={t('adminOps.staff.form.email')} optional type="email" autoComplete="off" {...register('email')} error={errors.email?.message} hint={t('adminOps.staff.form.emailHint')} />
          <Input label={t('adminOps.staff.form.designation')} required {...register('designation')} error={errors.designation?.message} placeholder={t('adminOps.staff.form.designationPlaceholder')} />
          <DateInput label={t('adminOps.staff.form.joiningDate')} required {...register('joining_date')} error={errors.joining_date?.message} />
        </div>
        {!staff && (
          <fieldset className="space-y-2 rounded-2xl border border-line p-4">
            <legend className="px-1 text-sm font-semibold text-fg">{t('adminOps.staff.form.signIn')}</legend>
            <p className="text-sm text-muted">{t('adminOps.staff.form.signInHelp')}</p>
            <Controller
              control={control}
              name="password"
              render={({ field }) => (
                <LoginPasswordField value={field.value} onChange={field.onChange} error={errors.password?.message} disabled={save.isPending} />
              )}
            />
          </fieldset>
        )}
        {save.isError && <Notice tone="danger" title={t('adminOps.notSaved')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

function statusCopy(t: TFunction, status: Exclude<AccountStatus, 'invited'>, name: string): { title: string; label: string; description: string; done: string; destructive: boolean } {
  if (status === 'active') {
    return { title: t('adminOps.staff.accountStatus.activeTitle'), label: t('adminOps.staff.activate'), description: t('adminOps.staff.accountStatus.activeDescription'), done: t('adminOps.staff.accountStatus.activeDone', { name }), destructive: false };
  }
  if (status === 'suspended') {
    return { title: t('adminOps.staff.accountStatus.suspendedTitle'), label: t('adminOps.staff.accountStatus.suspendedLabel'), description: t('adminOps.staff.accountStatus.suspendedDescription'), done: t('adminOps.staff.accountStatus.suspendedDone', { name }), destructive: true };
  }
  return { title: t('adminOps.staff.accountStatus.deactivatedTitle'), label: t('adminOps.staff.accountStatus.deactivatedLabel'), description: t('adminOps.staff.accountStatus.deactivatedDescription'), done: t('adminOps.staff.accountStatus.deactivatedDone', { name }), destructive: true };
}

export function AccountStatusDialog({ staff, status, onClose }: { staff: StaffProfile; status: Exclude<AccountStatus, 'invited'>; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const copy = statusCopy(t, status, staff.full_name);
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={copy.title}
      description={copy.description}
      confirmLabel={copy.label}
      destructive={copy.destructive}
      requireReason
      onConfirm={async (reason) => {
        try {
          const result = await api.staff.setAccountStatus(staff.user_id, status, reason);
          notify.success(copy.done, result.sessions_revoked ? t('adminOps.staff.accountStatus.sessionsSignedOut') : undefined);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error(t('adminOps.staff.accountStatus.failed'), errorText(error));
          throw error;
        }
      }}
    >
      <p className="text-sm text-fg">{staff.full_name} <span className="text-muted tabular">· {staff.staff_code} · {staff.designation}</span></p>
    </ConfirmDialog>
  );
}

export function HealthAccessDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const current = hasHealthAccess(staff);
  const [grant, setGrant] = useState<'grant' | 'revoke'>(current ? 'revoke' : 'grant');
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminOps.staff.health.title')}
      description={t('adminOps.staff.health.description')}
      confirmLabel={grant === 'grant' ? t('adminOps.staff.health.grant') : t('adminOps.removeAccess')}
      destructive={grant === 'grant'}
      requireReason
      reasonLabel={t('adminOps.whyChange')}
      onConfirm={async (reason) => {
        try {
          // The reason is stored with the before/after permissions in the audit log.
          await api.staff.updatePermissions(staff.user_id, { health_access: grant === 'grant' }, reason);
          notify.success(grant === 'grant' ? t('adminOps.staff.health.granted') : t('adminOps.staff.health.removed'), staff.full_name);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error(t('adminOps.permissionUpdateFailed'), errorText(error));
          throw error;
        }
      }}
    >
      <p className="flex items-center gap-2 text-sm text-fg">
        <ShieldCheck aria-hidden className="size-4 text-muted" />
        {t(current === undefined ? 'adminOps.staff.health.currentUnknown' : current ? 'adminOps.staff.health.currentHas' : 'adminOps.staff.health.currentNone', { name: staff.full_name })}
      </p>
      <RadioGroup
        name="health-access"
        label={t('adminOps.changeTo')}
        value={grant}
        onChange={(v) => setGrant(v as 'grant' | 'revoke')}
        options={[
          { value: 'grant', label: t('adminOps.staff.health.allow') },
          { value: 'revoke', label: t('adminOps.staff.health.deny') },
        ]}
      />
    </ConfirmDialog>
  );
}

/** Admin resets a staff login's password (staff cannot change their own). */
export function ResetStaffPasswordDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  return (
    <LoginPasswordDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      mode="reset"
      name={staff.full_name}
      phone={staff.phone}
      onSave={(password) => api.staff.setLoginPassword(staff.user_id, password)}
      onSaved={() => {
        notify.success(t('adminOps.staff.passwordReset'), t('adminOps.staff.passwordResetHint', { name: staff.full_name }));
        invalidateStaffData(qc);
      }}
    />
  );
}

export function RevokeSessionsDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminOps.staff.revoke.title')}
      description={t('adminOps.staff.revoke.description')}
      confirmLabel={t('adminOps.staff.revoke.confirm')}
      destructive
      onConfirm={async () => {
        try {
          await api.staff.revokeSessions(staff.user_id);
          notify.success(t('adminOps.staff.revoke.done'), staff.full_name);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error(t('adminOps.staff.revoke.failed'), errorText(error));
          throw error;
        }
      }}
    >
      <p className="text-sm text-fg">{staff.full_name} <span className="text-muted tabular">· {staff.staff_code}</span></p>
    </ConfirmDialog>
  );
}
