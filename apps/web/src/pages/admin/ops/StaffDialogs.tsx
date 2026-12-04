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
import { CredentialsHandover, LoginPasswordDialog, LoginPasswordField, loginIdForPhone } from './LoginCredentials';

export const PERMISSION_LABEL: Record<keyof RolePermissions, string> = {
  health_access: 'Health declarations',
  export_reports: 'Export reports',
  manage_payments: 'Payments',
  reverse_payments: 'Reverse payments',
  manage_staff: 'Staff',
  manage_settings: 'Settings',
  manage_roles: 'Roles',
  manage_coupons: 'Coupons',
  send_whatsapp: 'WhatsApp queue',
  import_data: 'Import existing data',
  verify_upi_payments: 'Verify UPI payments',
};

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
  full_name: z.string().trim().min(2, 'Enter the staff member’s name').max(120),
  phone: z.string().trim().refine(isValidIndianPhone, 'Enter a valid 10-digit mobile number'),
  email: z.string().trim().email('Enter a valid email address').or(z.literal('')),
  designation: z.string().trim().min(2, 'Enter a designation, e.g. Trainer').max(80),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the joining date'),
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
        notify.success('Staff profile saved', s.staff_code);
        onClose();
        return;
      }
      notify.success('Staff member added', `Login ID ${loginIdForPhone(v.phone)}. Hand the password over in person; it is not shown again.`);
      setCreated({ name: s.full_name, phone: v.phone, password: v.password });
    },
  });
  if (created) {
    return (
      <Dialog
        open
        onOpenChange={(o) => { if (!o) onClose(); }}
        title="Staff member added"
        size="lg"
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <CredentialsHandover name={created.name} loginId={loginIdForPhone(created.phone)} password={created.password} />
        <p className="mt-3 text-sm text-muted">Staff cannot change their own password. Reset it from the staff list if it is lost.</p>
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={staff ? `Edit ${staff.full_name}` : 'Add staff member'}
      description={staff ? <span className="tabular">Staff ID {staff.staff_code}</span> : 'A unique staff ID is assigned automatically.'}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="staff-form" loading={save.isPending}>{staff ? 'Save changes' : 'Add staff member'}</Button>
        </>
      }
    >
      <form id="staff-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Full name" required autoComplete="off" {...register('full_name')} error={errors.full_name?.message} />
          <Input
            label="Mobile number"
            required
            type="tel"
            inputMode="numeric"
            {...register('phone')}
            error={errors.phone?.message}
            hint={staff ? '10-digit Indian mobile. Changing it does not change their login ID.' : '10-digit Indian mobile. This is their login ID.'}
          />
          <Input label="Email" optional type="email" autoComplete="off" {...register('email')} error={errors.email?.message} hint="For contact only; not used to sign in" />
          <Input label="Designation / role" required {...register('designation')} error={errors.designation?.message} placeholder="Trainer, Front desk…" />
          <DateInput label="Joining date" required {...register('joining_date')} error={errors.joining_date?.message} />
        </div>
        {!staff && (
          <fieldset className="space-y-2 rounded-2xl border border-line p-4">
            <legend className="px-1 text-sm font-semibold text-fg">Sign-in</legend>
            <p className="text-sm text-muted">They sign in with their mobile number and this password. Hand it over in person; staff cannot change it themselves.</p>
            <Controller
              control={control}
              name="password"
              render={({ field }) => (
                <LoginPasswordField value={field.value} onChange={field.onChange} error={errors.password?.message} disabled={save.isPending} />
              )}
            />
          </fieldset>
        )}
        {save.isError && <Notice tone="danger" title="Not saved">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

const STATUS_COPY: Record<Exclude<AccountStatus, 'invited'>, { title: string; label: string; description: string; destructive: boolean }> = {
  active: { title: 'Activate account?', label: 'Activate', description: 'The staff member can sign in and record attendance again.', destructive: false },
  suspended: { title: 'Suspend account?', label: 'Suspend', description: 'Sign-in is blocked and active sessions are signed out. You can reactivate later. History is kept.', destructive: true },
  deactivated: { title: 'Deactivate staff member?', label: 'Deactivate', description: 'Use when someone has left. Sign-in is blocked and sessions are signed out. Attendance and audit history are kept; the staff ID is never reused.', destructive: true },
};

export function AccountStatusDialog({ staff, status, onClose }: { staff: StaffProfile; status: Exclude<AccountStatus, 'invited'>; onClose: () => void }) {
  const qc = useQueryClient();
  const copy = STATUS_COPY[status];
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
          notify.success(`${staff.full_name}: ${copy.label.toLowerCase()}d`, result.sessions_revoked ? 'Active sessions were signed out.' : undefined);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error('Couldn’t change the account status', errorText(error));
          throw error;
        }
      }}
    >
      <p className="text-sm text-fg">{staff.full_name} <span className="text-muted tabular">· {staff.staff_code} · {staff.designation}</span></p>
    </ConfirmDialog>
  );
}

export function HealthAccessDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const qc = useQueryClient();
  const current = hasHealthAccess(staff);
  const [grant, setGrant] = useState<'grant' | 'revoke'>(current ? 'revoke' : 'grant');
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Health declaration access"
      description="Health declarations are sensitive. Grant access only to staff who need it for member safety. Every change and every view is recorded in the audit log."
      confirmLabel={grant === 'grant' ? 'Grant access' : 'Remove access'}
      destructive={grant === 'grant'}
      requireReason
      reasonLabel="Why is this change needed?"
      onConfirm={async (reason) => {
        try {
          // The reason is stored with the before/after permissions in the audit log.
          await api.staff.updatePermissions(staff.user_id, { health_access: grant === 'grant' }, reason);
          notify.success(grant === 'grant' ? 'Health access granted' : 'Health access removed', staff.full_name);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error('Couldn’t update the permission', errorText(error));
          throw error;
        }
      }}
    >
      <p className="flex items-center gap-2 text-sm text-fg">
        <ShieldCheck aria-hidden className="size-4 text-muted" />
        {staff.full_name}: currently {current === undefined ? 'unknown' : current ? 'has access' : 'no access'}
      </p>
      <RadioGroup
        name="health-access"
        label="Change to"
        value={grant}
        onChange={(v) => setGrant(v as 'grant' | 'revoke')}
        options={[
          { value: 'grant', label: 'Allow viewing health declarations' },
          { value: 'revoke', label: 'No access to health declarations' },
        ]}
      />
    </ConfirmDialog>
  );
}

/** Admin resets a staff login's password (staff cannot change their own). */
export function ResetStaffPasswordDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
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
        notify.success('Password reset', `${staff.full_name} was signed out on all devices. Hand the new password over in person.`);
        invalidateStaffData(qc);
      }}
    />
  );
}

export function RevokeSessionsDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Sign out of all devices?"
      description="Use this if a phone was lost or a password may be known to someone else. The account stays active; they need to sign in again."
      confirmLabel="Sign out everywhere"
      destructive
      onConfirm={async () => {
        try {
          await api.staff.revokeSessions(staff.user_id);
          notify.success('Signed out on all devices', staff.full_name);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error('Couldn’t sign out the sessions', errorText(error));
          throw error;
        }
      }}
    >
      <p className="text-sm text-fg">{staff.full_name} <span className="text-muted tabular">· {staff.staff_code}</span></p>
    </ConfirmDialog>
  );
}
