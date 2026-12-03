import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isValidIndianPhone } from '@/lib/phone';
import { gymToday } from '@/lib/dates';
import { Button, Checkbox, ConfirmDialog, DateInput, Dialog, Input, Notice, RadioGroup, notify } from '@/components/ui';
import type { AccountStatus, RolePermissions, StaffProfile } from '@/types/domain';
import { errorText } from '../finance/shared';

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
  email: z.string().trim().email('Enter a valid email address'),
  designation: z.string().trim().min(2, 'Enter a designation, e.g. Trainer').max(80),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the joining date'),
  create_login: z.boolean(),
});
type StaffForm = z.infer<typeof staffSchema>;

export function StaffFormDialog({ staff, onClose }: { staff: StaffProfile | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { register, handleSubmit, formState: { errors } } = useForm<StaffForm>({
    resolver: zodResolver(staffSchema),
    defaultValues: {
      full_name: staff?.full_name ?? '',
      phone: staff?.phone ?? '',
      email: staff?.email ?? '',
      designation: staff?.designation ?? '',
      joining_date: staff?.joining_date ?? gymToday(),
      create_login: true,
    },
    mode: 'onTouched',
  });
  const save = useMutation({
    mutationFn: (v: StaffForm) => {
      const { create_login, ...rest } = v;
      return staff ? api.staff.update(staff.id, rest) : api.staff.create({ ...rest, create_login });
    },
    meta: { silentError: true },
    onSuccess: (s, v) => {
      notify.success(staff ? 'Staff profile saved' : 'Staff member added', !staff && v.create_login ? `An activation invite was sent to ${v.email}` : s.staff_code);
      invalidateStaffData(qc);
      onClose();
    },
  });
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
          <Input label="Mobile number" required type="tel" inputMode="numeric" {...register('phone')} error={errors.phone?.message} hint="10-digit Indian mobile" />
          <Input label="Email" required type="email" {...register('email')} error={errors.email?.message} hint="Used for sign-in" />
          <Input label="Designation / role" required {...register('designation')} error={errors.designation?.message} placeholder="Trainer, Front desk…" />
          <DateInput label="Joining date" required {...register('joining_date')} error={errors.joining_date?.message} />
        </div>
        {!staff && <Checkbox label="Invite to sign in" description="Sends an activation email. The account stays ‘Invited’ until they set a password." {...register('create_login')} />}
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

export function ResendInviteDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Resend sign-in invite?"
      description={`A new activation email is sent to ${staff.email}. Earlier invite links stop working.`}
      confirmLabel="Resend invite"
      onConfirm={async () => {
        try {
          await api.staff.resendInvite(staff.user_id);
          notify.success('Invite sent again', staff.email);
          invalidateStaffData(qc);
        } catch (error) {
          notify.error('Couldn’t resend the invite', errorText(error));
          throw error;
        }
      }}
    >
      <p className="text-sm text-fg">{staff.full_name} <span className="text-muted tabular">· {staff.staff_code}</span></p>
    </ConfirmDialog>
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
