import type React from 'react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, FilePlus2, GitMerge, History, KeyRound, MoreHorizontal, Pencil, RefreshCw, ShieldCheck } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { can } from '@/lib/permissions';
import { formatINR } from '@/lib/money';
import { formatDate, relativeDaysLabel } from '@/lib/dates';
import { displayPhone, preferredChannelLabel } from '@/lib/phone';
import {
  Avatar,
  Button,
  Card,
  DescriptionList,
  ErrorState,
  LoadingState,
  MetricCard,
  Notice,
  PageHeader,
  PermissionDenied,
  StatusChip,
  Tabs,
  buttonStyles,
  toast,
} from '@/components/ui';
import type { MemberDetail } from '@/types/domain';
import { MembershipsTab } from './members/detail-memberships';
import { InvoicesTab, PaymentsTab } from './members/detail-billing';
import { HealthTab } from './members/detail-health';
import { ActivityTab, NotesTab, NotificationsTab } from './members/detail-comms';
import { DeactivateDialog, EditProfileDialog, MergeDialog } from './members/detail-actions';
import { AddExistingInvoiceDialog, AddExistingMembershipDialog } from './import/manual-entry';
import { canImportData } from '@/lib/imports/csv';
import { LoginPasswordDialog } from './ops/LoginCredentials';
import { ChangeDatesDialog } from './finance/ChangeDatesDialog';

const TABS = ['overview', 'memberships', 'health', 'payments', 'invoices', 'notifications', 'notes', 'activity'] as const;
type Tab = (typeof TABS)[number];

export default function AdminMemberDetail() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: Tab = (TABS as readonly string[]).includes(tabParam ?? '') ? (tabParam as Tab) : 'overview';
  const [dialog, setDialog] = useState<'edit' | 'change-dates' | 'deactivate' | 'merge' | 'create-login' | 'reset-password' | 'existing-membership' | 'existing-invoice' | null>(null);
  const qc = useQueryClient();

  const member = useQuery({ queryKey: ['member', id], queryFn: () => api.members.get(id), enabled: Boolean(id) });
  const refreshMember = () => {
    void qc.invalidateQueries({ queryKey: ['member', id] });
    void qc.invalidateQueries({ queryKey: ['members'] });
  };

  if (member.isPending) return <LoadingState variant="detail" label="Loading member" />;
  if (member.isError) {
    const code = (member.error as { code?: string }).code;
    if (code === 'FORBIDDEN') return <PermissionDenied backTo="/admin/members" backLabel="Back to members" />;
    if (code === 'NOT_FOUND') {
      return <ErrorState title="Member not found" message="This member record does not exist or has been removed." />;
    }
    return <ErrorState title="Couldn’t load this member" error={member.error} onRetry={() => void member.refetch()} retrying={member.isRefetching} />;
  }

  const m = member.data;
  const merged = Boolean(m.merged_into_member_id);
  const cancelled = m.status === 'cancelled';
  const canMerge = can(user?.role, 'member:merge');
  const isAdmin = user?.role === 'admin';
  const canCreateLogin = isAdmin && !m.auth_user_id && !cancelled;
  const canResetPassword = isAdmin && Boolean(m.auth_user_id) && !merged;
  const canAddExisting = canImportData(user) && !cancelled;

  const setTab = (value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === 'overview') next.delete('tab');
        else next.set('tab', value);
        return next;
      },
      { replace: true },
    );

  const panel: Record<Tab, React.ReactNode> = {
    overview: <Overview member={m} onOpenTab={setTab} onChangeDates={isAdmin && !merged && !cancelled ? () => setDialog('change-dates') : undefined} />,
    memberships: <MembershipsTab member={m} />,
    health: <HealthTab member={m} />,
    payments: <PaymentsTab member={m} />,
    invoices: <InvoicesTab member={m} />,
    notifications: <NotificationsTab member={m} />,
    notes: <NotesTab member={m} />,
    activity: <ActivityTab member={m} />,
  };

  return (
    <div>
      <PageHeader
        backTo="/admin/members"
        backLabel="Members"
        title={
          <span className="flex items-center gap-3">
            <Avatar name={m.full_name} size="lg" src={m.photo_url ?? undefined} />
            <span className="min-w-0">
              {m.full_name}
              <span className="block text-sm font-medium tabular text-muted">{m.member_code}</span>
            </span>
          </span>
        }
        meta={
          <>
            <StatusChip status={m.status} kind="member" size="md" />
            {m.current_membership && <StatusChip status={m.current_membership.effective_status} kind="membership" label={`${m.current_membership.plan_name} · ${relativeDaysLabel(m.current_membership.days_remaining)}`} />}
            {m.auth_user_id && <StatusChip status="active" kind="account" label="Member app access" icon={<ShieldCheck aria-hidden className="size-3.5" />} tone="info" />}
          </>
        }
        actions={
          !merged && (
            <>
              <Button variant="secondary" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setDialog('edit')} disabled={cancelled}>
                Edit
              </Button>
              <Button leftIcon={<RefreshCw aria-hidden className="size-4" />} onClick={() => setTab('memberships')} disabled={cancelled}>
                {m.current_membership ? 'Renew / manage' : 'Assign plan'}
              </Button>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button type="button" aria-label="More actions" className={buttonStyles({ variant: 'ghost' })}>
                    <MoreHorizontal aria-hidden className="size-5" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content align="end" sideOffset={6} className="theme-light z-[70] min-w-52 rounded-2xl border border-line bg-surface p-1 text-fg shadow-lift">
                    {canCreateLogin && (
                      <DropdownMenu.Item onSelect={() => setDialog('create-login')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <KeyRound aria-hidden className="size-4" />
                        <span>
                          Create member login
                          <span className="block text-xs text-muted">Mobile number + a password you set</span>
                        </span>
                      </DropdownMenu.Item>
                    )}
                    {canResetPassword && (
                      <DropdownMenu.Item onSelect={() => setDialog('reset-password')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <KeyRound aria-hidden className="size-4" /> Reset login password
                      </DropdownMenu.Item>
                    )}
                    {canAddExisting && (
                      <DropdownMenu.Item onSelect={() => setDialog('existing-membership')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <History aria-hidden className="size-4" /> Add existing membership
                      </DropdownMenu.Item>
                    )}
                    {canAddExisting && (
                      <DropdownMenu.Item onSelect={() => setDialog('existing-invoice')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <FilePlus2 aria-hidden className="size-4" /> Add existing invoice / payment
                      </DropdownMenu.Item>
                    )}
                    {canMerge && (
                      <DropdownMenu.Item onSelect={() => setDialog('merge')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <GitMerge aria-hidden className="size-4" /> Merge duplicate record
                      </DropdownMenu.Item>
                    )}
                    <DropdownMenu.Item
                      disabled={cancelled}
                      onSelect={() => setDialog('deactivate')}
                      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm text-danger-fg outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-raised"
                    >
                      <Ban aria-hidden className="size-4" /> Deactivate member
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </>
          )
        }
      />

      {merged && (
        <Notice tone="warn" className="mb-4" title="This record was merged" action={<Link className={buttonStyles({ variant: 'secondary', size: 'sm' })} to={`/admin/members/${m.merged_into_member_id}`}>Open kept record</Link>}>
          Its history now lives on the kept record. This page is read-only.
        </Notice>
      )}
      {cancelled && !merged && (
        <Notice tone="info" className="mb-4" title={`Deactivated ${m.deactivated_at ? formatDate(m.deactivated_at) : ''}`}>
          History is kept for records and audit. Reminders are stopped.
        </Notice>
      )}

      <Tabs
        label="Member sections"
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'overview', label: 'Overview' },
          { value: 'memberships', label: 'Memberships', count: m.memberships.length },
          { value: 'health', label: 'Health' },
          { value: 'payments', label: 'Payments', count: m.payments.length },
          { value: 'invoices', label: 'Invoices', count: m.invoices.length },
          { value: 'notifications', label: 'Notifications' },
          { value: 'notes', label: 'Notes' },
          { value: 'activity', label: 'Activity' },
        ]}
      />
      <div role="tabpanel" aria-label={tab} className="mt-4">
        {panel[tab]}
      </div>

      <EditProfileDialog member={m} open={dialog === 'edit'} onOpenChange={(o) => setDialog(o ? 'edit' : null)} />
      {m.current_membership && (
        <ChangeDatesDialog membership={m.current_membership} open={dialog === 'change-dates'} onOpenChange={(o) => setDialog(o ? 'change-dates' : null)} />
      )}
      <DeactivateDialog member={m} open={dialog === 'deactivate'} onOpenChange={(o) => setDialog(o ? 'deactivate' : null)} />
      {/* Stays mounted after success (auth_user_id is then set) so the hand-over details remain visible. */}
      {(canCreateLogin || dialog === 'create-login') && (
        <LoginPasswordDialog
          open={dialog === 'create-login'}
          onOpenChange={(o) => setDialog(o ? 'create-login' : null)}
          mode="create"
          name={m.full_name}
          phone={m.phone}
          memberMobileDefault
          onSave={(password, { useMobile }) => api.members.createLogin(m.id, useMobile ? undefined : password)}
          onSaved={() => {
            toast.success('Member login created', { description: `${m.full_name} signs in with their full name and the password you chose.` });
            refreshMember();
          }}
        />
      )}
      {canResetPassword && m.auth_user_id && (
        <LoginPasswordDialog
          open={dialog === 'reset-password'}
          onOpenChange={(o) => setDialog(o ? 'reset-password' : null)}
          mode="reset"
          name={m.full_name}
          phone={m.phone}
          memberMobileDefault
          onSave={(password, { useMobile }) => api.members.setLoginPassword(m.auth_user_id!, useMobile ? undefined : password)}
          onSaved={() => toast.success('Password reset', { description: `${m.full_name} was signed out on all devices.` })}
        />
      )}
      {canMerge && <MergeDialog member={m} open={dialog === 'merge'} onOpenChange={(o) => setDialog(o ? 'merge' : null)} />}
      {canAddExisting && (
        <>
          <AddExistingMembershipDialog member={m} open={dialog === 'existing-membership'} onOpenChange={(o) => setDialog(o ? 'existing-membership' : null)} />
          <AddExistingInvoiceDialog member={m} open={dialog === 'existing-invoice'} onOpenChange={(o) => setDialog(o ? 'existing-invoice' : null)} />
        </>
      )}
    </div>
  );
}

/** Overview never shows health data (it lives only in the restricted Health tab). */
function Overview({ member: m, onOpenTab, onChangeDates }: { member: MemberDetail; onOpenTab: (tab: string) => void; onChangeDates?: () => void }) {
  const cm = m.current_membership;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label="Days remaining" value={cm?.days_remaining ?? '—'} unit={cm ? 'days' : undefined} tone={cm && cm.days_remaining !== null && cm.days_remaining <= 4 ? 'warn' : 'positive'} hint={cm ? `Ends ${formatDate(cm.end_date)}` : 'No current membership'} />
        <MetricCard label="Outstanding" value={formatINR(m.outstanding_minor)} tone={m.outstanding_minor > 0 ? 'danger' : 'default'} hint={cm && cm.outstanding_minor > 0 ? `Due ${formatDate(cm.due_date)}` : undefined} />
        <MetricCard label="Total paid" value={formatINR(m.total_paid_minor)} tone="positive" />
        <MetricCard label="Member since" value={formatDate(m.joined_on, 'MMM yyyy')} hint={formatDate(m.joined_on)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card as="section" aria-labelledby="ov-profile" className="min-w-0">
          <h2 id="ov-profile" className="mb-3 font-display text-lg font-semibold">Profile</h2>
          <DescriptionList
            items={[
              { label: 'Mobile', value: <a className="tabular hover:underline" href={`tel:${m.phone}`}>{displayPhone(m.phone)}</a> },
              { label: 'Email', value: m.email ?? 'Not provided' },
              { label: 'Date of birth', value: m.date_of_birth ? formatDate(m.date_of_birth) : 'Not provided' },
              { label: 'Preferred channel', value: preferredChannelLabel(m.preferred_channel) },
              { label: 'Address', value: m.address ?? 'Not provided' },
              { label: 'Emergency contact', value: <span>{m.emergency_contact_name}<span className="block tabular text-muted">{displayPhone(m.emergency_contact_phone)}</span></span> },
            ]}
          />
          {m.notes && (
            <div className="mt-4 rounded-xl bg-surface-sunken p-3 text-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Internal note</p>
              <p className="mt-1 whitespace-pre-wrap">{m.notes}</p>
            </div>
          )}
        </Card>

        <Card as="section" aria-labelledby="ov-ms" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <h2 id="ov-ms" className="font-display text-lg font-semibold">Current membership</h2>
            <div className="-mr-2 flex flex-wrap gap-1">
              {cm && onChangeDates && cm.status !== 'cancelled' && <Button size="sm" variant="ghost" onClick={onChangeDates}>Change dates</Button>}
              <Button size="sm" variant="ghost" onClick={() => onOpenTab('memberships')}>Manage</Button>
            </div>
          </div>
          {cm ? (
            <DescriptionList
              items={[
                { label: 'Plan', value: cm.plan_name },
                { label: 'Status', value: <StatusChip status={cm.effective_status} kind="membership" /> },
                { label: 'Period', value: <span className="tabular">{formatDate(cm.start_date)} – {formatDate(cm.end_date)}</span> },
                { label: 'Fee due date', value: <span className="tabular">{formatDate(cm.due_date)}</span> },
                { label: 'Total', value: <span className="tabular">{formatINR(cm.total_minor)}</span> },
                { label: 'Paid / balance', value: <span className="tabular">{formatINR(cm.paid_minor)} / {formatINR(cm.outstanding_minor)}</span> },
              ]}
            />
          ) : (
            <p className="text-sm text-muted">No current membership. Assign or renew a plan from the Memberships tab.</p>
          )}
        </Card>
      </div>

      {m.tasks.some((t) => t.status === 'open' || t.status === 'in_progress') && (
        <Notice tone="info" title="Open follow-ups" action={<Button size="sm" variant="secondary" onClick={() => onOpenTab('activity')}>View</Button>}>
          {m.tasks.filter((t) => t.status === 'open' || t.status === 'in_progress').map((t) => t.title).join(' · ')}
        </Notice>
      )}
    </div>
  );
}
