import type React from 'react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Camera, FilePlus2, GitMerge, History, KeyRound, MoreHorizontal, Pencil, RefreshCw, ShieldCheck } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { can } from '@/lib/permissions';
import { formatINR } from '@/lib/money';
import { formatDate, relativeDaysLabel } from '@/lib/dates';
import { displayPhone, preferredChannelLabel } from '@/lib/phone';
import { useT } from '@/lib/i18n';
import { SectionTitle } from '@/components/member-ui';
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
import { BodyTab } from './members/detail-body';
import { MemberGoalsPanel } from '@/components/goals/MemberGoalsPanel';
import { ActivityTab, NotesTab, NotificationsTab } from './members/detail-comms';
import { DeactivateDialog, EditProfileDialog, MergeDialog, ReactivateDialog } from './members/detail-actions';
import { AddExistingInvoiceDialog, AddExistingMembershipDialog } from './import/manual-entry';
import { canImportData } from '@/lib/imports/csv';
import { MemberPhotoDialog } from '@/components/photo-dialogs';
import { LoginPasswordDialog } from './ops/LoginCredentials';
import { ChangeDatesDialog } from './finance/ChangeDatesDialog';

const TABS = ['overview', 'memberships', 'health', 'body', 'goals', 'payments', 'invoices', 'notifications', 'notes', 'activity'] as const;
type Tab = (typeof TABS)[number];

export default function AdminMemberDetail() {
  const t = useT();
  const { id = '' } = useParams();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: Tab = (TABS as readonly string[]).includes(tabParam ?? '') ? (tabParam as Tab) : 'overview';
  const [dialog, setDialog] = useState<'photo' | 'edit' | 'change-dates' | 'deactivate' | 'reactivate' | 'merge' | 'create-login' | 'reset-password' | 'existing-membership' | 'existing-invoice' | null>(null);
  const qc = useQueryClient();

  const member = useQuery({ queryKey: ['member', id], queryFn: () => api.members.get(id), enabled: Boolean(id) });
  const refreshMember = () => {
    void qc.invalidateQueries({ queryKey: ['member', id] });
    void qc.invalidateQueries({ queryKey: ['members'] });
  };

  if (member.isPending) return <LoadingState variant="detail" label={t('adminMembers.detail.loading')} />;
  if (member.isError) {
    const code = (member.error as { code?: string }).code;
    if (code === 'FORBIDDEN') return <PermissionDenied backTo="/admin/members" backLabel={t('adminMembers.detail.backToMembers')} />;
    if (code === 'NOT_FOUND') {
      return <ErrorState title={t('adminMembers.detail.notFound')} message={t('adminMembers.detail.notFoundDescription')} />;
    }
    return <ErrorState title={t('adminMembers.detail.loadFailed')} error={member.error} onRetry={() => void member.refetch()} retrying={member.isRefetching} />;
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
    body: <BodyTab member={m} />,
    goals: <MemberGoalsPanel memberId={m.id} />,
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
        backLabel={t('adminMembers.common.members')}
        title={
          <span className="flex items-center gap-3">
            {isAdmin && !merged ? (
              <button
                type="button"
                onClick={() => setDialog('photo')}
                className="focus-ring group relative shrink-0 rounded-full"
              >
                <Avatar name={m.full_name} size="lg" src={m.photo_url} />
                <span aria-hidden className="absolute -bottom-0.5 -right-0.5 flex size-6 items-center justify-center rounded-full border-2 border-canvas bg-brand text-ink group-hover:bg-brand-400">
                  <Camera className="size-3.5" />
                </span>
                <span className="sr-only">{t('photo.changePhotoOf', { name: m.full_name })}</span>
              </button>
            ) : (
              <Avatar name={m.full_name} size="lg" src={m.photo_url} />
            )}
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
            {m.auth_user_id && <StatusChip status="active" kind="account" label={t('adminMembers.detail.appAccess')} icon={<ShieldCheck aria-hidden className="size-3.5" />} tone="info" />}
          </>
        }
        actions={
          !merged && (
            <>
              <Button variant="secondary" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setDialog('edit')} disabled={cancelled}>
                {t('adminMembers.detail.edit')}
              </Button>
              <Button leftIcon={<RefreshCw aria-hidden className="size-4" />} onClick={() => setTab('memberships')} disabled={cancelled}>
                {m.current_membership ? t('adminMembers.detail.renewManage') : t('adminMembers.detail.assignPlan')}
              </Button>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button type="button" aria-label={t('common.moreActions')} className={buttonStyles({ variant: 'ghost' })}>
                    <MoreHorizontal aria-hidden className="size-5" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content align="end" sideOffset={6} className="theme-dark member-shell z-[70] min-w-52 rounded-3xl border border-white/[0.07] bg-surface p-1.5 text-fg shadow-lift">
                    {canCreateLogin && (
                      <DropdownMenu.Item onSelect={() => setDialog('create-login')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <KeyRound aria-hidden className="size-4" />
                        <span>
                          {t('adminMembers.detail.menu.createLogin')}
                          <span className="block text-xs text-muted">{t('adminMembers.detail.menu.createLoginHint')}</span>
                        </span>
                      </DropdownMenu.Item>
                    )}
                    {canResetPassword && (
                      <DropdownMenu.Item onSelect={() => setDialog('reset-password')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <KeyRound aria-hidden className="size-4" /> {t('adminMembers.detail.menu.resetPassword')}
                      </DropdownMenu.Item>
                    )}
                    {canAddExisting && (
                      <DropdownMenu.Item onSelect={() => setDialog('existing-membership')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <History aria-hidden className="size-4" /> {t('adminMembers.detail.menu.addExistingMembership')}
                      </DropdownMenu.Item>
                    )}
                    {canAddExisting && (
                      <DropdownMenu.Item onSelect={() => setDialog('existing-invoice')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <FilePlus2 aria-hidden className="size-4" /> {t('adminMembers.detail.menu.addExistingInvoice')}
                      </DropdownMenu.Item>
                    )}
                    {canMerge && (
                      <DropdownMenu.Item onSelect={() => setDialog('merge')} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
                        <GitMerge aria-hidden className="size-4" /> {t('adminMembers.detail.menu.merge')}
                      </DropdownMenu.Item>
                    )}
                    {cancelled && isAdmin ? (
                      <DropdownMenu.Item
                        onSelect={() => setDialog('reactivate')}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm text-positive-fg outline-none data-[highlighted]:bg-surface-raised"
                      >
                        <RefreshCw aria-hidden className="size-4" /> {t('adminMembers.detail.menu.reactivate')}
                      </DropdownMenu.Item>
                    ) : (
                      <DropdownMenu.Item
                        disabled={cancelled}
                        onSelect={() => setDialog('deactivate')}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl px-3 text-sm text-danger-fg outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-raised"
                      >
                        <Ban aria-hidden className="size-4" /> {t('adminMembers.detail.menu.deactivate')}
                      </DropdownMenu.Item>
                    )}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </>
          )
        }
      />

      {merged && (
        <Notice tone="warn" className="mb-4" title={t('adminMembers.detail.merged.title')} action={<Link className={buttonStyles({ variant: 'secondary', size: 'sm' })} to={`/admin/members/${m.merged_into_member_id}`}>{t('adminMembers.detail.merged.open')}</Link>}>
          {t('adminMembers.detail.merged.body')}
        </Notice>
      )}
      {cancelled && !merged && (
        <Notice
          tone="info"
          className="mb-4"
          title={t('adminMembers.detail.deactivated.title', { date: m.deactivated_at ? formatDate(m.deactivated_at) : '' }).trim()}
          action={isAdmin ? (
            <Button size="sm" variant="secondary" leftIcon={<RefreshCw aria-hidden className="size-3.5" />} onClick={() => setDialog('reactivate')}>
              {t('adminMembers.detail.menu.reactivate')}
            </Button>
          ) : undefined}
        >
          {t('adminMembers.detail.deactivated.body')}
        </Notice>
      )}

      <Tabs
        label={t('adminMembers.detail.tabsLabel')}
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'overview', label: t('adminMembers.detail.tabs.overview') },
          { value: 'memberships', label: t('adminMembers.detail.tabs.memberships'), count: m.memberships.length },
          { value: 'health', label: t('adminMembers.detail.tabs.health') },
          { value: 'body', label: t('adminMembers.detail.tabs.body') },
          { value: 'goals', label: t('adminMembers.detail.tabs.goals') },
          { value: 'payments', label: t('adminMembers.detail.tabs.payments'), count: m.payments.length },
          { value: 'invoices', label: t('adminMembers.detail.tabs.invoices'), count: m.invoices.length },
          { value: 'notifications', label: t('adminMembers.detail.tabs.notifications') },
          { value: 'notes', label: t('adminMembers.detail.tabs.notes') },
          { value: 'activity', label: t('adminMembers.detail.tabs.activity') },
        ]}
        variant="pill"
      />
      <div role="tabpanel" aria-label={t(`adminMembers.detail.tabs.${tab}`)} className="mt-4">
        {panel[tab]}
      </div>

      <EditProfileDialog member={m} open={dialog === 'edit'} onOpenChange={(o) => setDialog(o ? 'edit' : null)} />
      {isAdmin && (
        <MemberPhotoDialog
          open={dialog === 'photo'}
          onOpenChange={(o) => setDialog(o ? 'photo' : null)}
          memberId={m.id}
          name={m.full_name}
          current={m.photo_url}
        />
      )}
      {m.current_membership && (
        <ChangeDatesDialog membership={m.current_membership} open={dialog === 'change-dates'} onOpenChange={(o) => setDialog(o ? 'change-dates' : null)} />
      )}
      <DeactivateDialog member={m} open={dialog === 'deactivate'} onOpenChange={(o) => setDialog(o ? 'deactivate' : null)} />
      <ReactivateDialog member={m} open={dialog === 'reactivate'} onOpenChange={(o) => setDialog(o ? 'reactivate' : null)} />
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
            toast.success(t('adminMembers.detail.loginCreated'), { description: t('adminMembers.detail.loginCreatedDescription', { name: m.full_name }) });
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
          onSaved={() => toast.success(t('adminMembers.detail.passwordReset'), { description: t('adminMembers.detail.passwordResetDescription', { name: m.full_name }) })}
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
  const t = useT();
  const cm = m.current_membership;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label={t('adminMembers.detail.overview.daysRemaining')} value={cm?.days_remaining ?? '—'} unit={cm ? t('adminMembers.detail.overview.days') : undefined} tone={cm && cm.days_remaining !== null && cm.days_remaining <= 4 ? 'warn' : 'positive'} hint={cm ? t('adminMembers.detail.overview.endsOn', { date: formatDate(cm.end_date) }) : t('adminMembers.detail.overview.noCurrent')} />
        <MetricCard label={t('adminMembers.detail.overview.outstanding')} value={formatINR(m.outstanding_minor)} tone={m.outstanding_minor > 0 ? 'danger' : 'default'} hint={cm && cm.outstanding_minor > 0 ? t('adminMembers.detail.overview.dueOn', { date: formatDate(cm.due_date) }) : undefined} />
        <MetricCard label={t('adminMembers.detail.overview.totalPaid')} value={formatINR(m.total_paid_minor)} tone="positive" />
        <MetricCard label={t('adminMembers.detail.overview.memberSince')} value={formatDate(m.joined_on, 'MMM yyyy')} hint={formatDate(m.joined_on)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card as="section" aria-labelledby="ov-profile" className="min-w-0">
          <SectionTitle id="ov-profile">{t('adminMembers.detail.overview.profile')}</SectionTitle>
          <DescriptionList
            items={[
              { label: t('adminMembers.detail.overview.mobile'), value: <a className="tabular hover:underline" href={`tel:${m.phone}`}>{displayPhone(m.phone)}</a> },
              { label: t('adminMembers.common.email'), value: m.email ?? t('adminMembers.common.notProvided') },
              { label: t('adminMembers.detail.overview.dateOfBirth'), value: m.date_of_birth ? formatDate(m.date_of_birth) : t('adminMembers.common.notProvided') },
              { label: t('adminMembers.detail.overview.preferredChannel'), value: preferredChannelLabel(m.preferred_channel) },
              { label: t('adminMembers.detail.overview.address'), value: m.address ?? t('adminMembers.common.notProvided') },
              { label: t('adminMembers.detail.overview.emergencyContact'), value: <span>{m.emergency_contact_name}<span className="block tabular text-muted">{displayPhone(m.emergency_contact_phone)}</span></span> },
            ]}
          />
          {m.notes && (
            <div className="mt-4 rounded-2xl bg-surface-sunken p-4 text-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t('adminMembers.detail.overview.internalNote')}</p>
              <p className="mt-1 whitespace-pre-wrap">{m.notes}</p>
            </div>
          )}
        </Card>

        <Card as="section" aria-labelledby="ov-ms" className="min-w-0">
          <SectionTitle
            id="ov-ms"
            className="flex-wrap gap-y-1"
            action={
              <div className="-mr-2 flex flex-wrap gap-1">
                {cm && onChangeDates && cm.status !== 'cancelled' && <Button size="sm" variant="ghost" onClick={onChangeDates}>{t('adminMembers.detail.overview.changeDates')}</Button>}
                <Button size="sm" variant="ghost" onClick={() => onOpenTab('memberships')}>{t('adminMembers.detail.overview.manage')}</Button>
              </div>
            }
          >
            {t('adminMembers.detail.overview.currentMembership')}
          </SectionTitle>
          {cm ? (
            <DescriptionList
              items={[
                { label: t('adminMembers.detail.overview.plan'), value: cm.plan_name },
                { label: t('adminMembers.detail.overview.status'), value: <StatusChip status={cm.effective_status} kind="membership" /> },
                { label: t('adminMembers.detail.overview.period'), value: <span className="tabular">{formatDate(cm.start_date)} – {formatDate(cm.end_date)}</span> },
                { label: t('adminMembers.detail.overview.feeDueDate'), value: <span className="tabular">{formatDate(cm.due_date)}</span> },
                { label: t('adminMembers.detail.overview.total'), value: <span className="tabular">{formatINR(cm.total_minor)}</span> },
                { label: t('adminMembers.detail.overview.paidBalance'), value: <span className="tabular">{formatINR(cm.paid_minor)} / {formatINR(cm.outstanding_minor)}</span> },
              ]}
            />
          ) : (
            <p className="text-sm text-muted">{t('adminMembers.detail.overview.noCurrentHint')}</p>
          )}
        </Card>
      </div>

      {m.tasks.some((task) => task.status === 'open' || task.status === 'in_progress') && (
        <Notice tone="info" title={t('adminMembers.detail.overview.openFollowUps')} action={<Button size="sm" variant="secondary" onClick={() => onOpenTab('activity')}>{t('common.view')}</Button>}>
          {m.tasks.filter((task) => task.status === 'open' || task.status === 'in_progress').map((task) => task.title).join(' · ')}
        </Notice>
      )}
    </div>
  );
}
