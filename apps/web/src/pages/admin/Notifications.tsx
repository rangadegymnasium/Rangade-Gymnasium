import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, RefreshCw, Send } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { can } from '@/lib/permissions';
import { useAuth } from '@/app/auth-context';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useT } from '@/lib/i18n';
import { Button, ConfirmDialog, PageHeader, PermissionDenied, Tabs, toast } from '@/components/ui';
import { IntegrationStatusCard, MessagingBanner, useIntegrations } from './comms/integration-status';
import { OutboxPanel, outboxQueryKey } from './comms/outbox-panel';
import { RulesPanel } from './comms/rules-panel';
import { TemplatesPanel } from './comms/templates-panel';
import { PausesPanel } from './comms/pauses-panel';

const TABS = [
  { value: 'outbox' },
  { value: 'rules' },
  { value: 'templates' },
  { value: 'pauses' },
  { value: 'status' },
] as const;
type TabValue = (typeof TABS)[number]['value'];

/** Reminder Centre (DSD 7.2, PRD 7, TSD 9.4). */
export default function AdminNotifications() {
  const { user } = useAuth();
  const t = useT();
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const integrations = useIntegrations();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: TabValue = TABS.some((x) => x.value === tabParam) ? (tabParam as TabValue) : 'outbox';
  const [confirmDispatch, setConfirmDispatch] = useState(false);

  const runScheduler = useMutation({
    mutationFn: () => api.notifications.runScheduler(),
    meta: { silentError: true },
    onSuccess: (r) => {
      const followUps = r.tasks_created ? ` · ${t('adminComms.centre.followUpTasks', { count: r.tasks_created })}` : '';
      toast.success(t('adminComms.centre.schedulerDone'), { description: `${t('adminComms.centre.schedulerSummary', { queued: r.queued, cancelled: r.cancelled, skipped: r.suppressed })}${followUps}` });
      void qc.invalidateQueries({ queryKey: outboxQueryKey });
      if (r.tasks_created) void qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (error) => toast.error(t('adminComms.centre.schedulerFailed'), { description: userMessageForError(error) }),
  });

  // Re-derives stored membership/member statuses (normally done by the daily cron job).
  const refreshStatuses = useMutation({
    mutationFn: () => api.notifications.refreshStatuses(),
    meta: { silentError: true },
    onSuccess: (r) => {
      toast.success(t('adminComms.centre.statusesRefreshed'), { description: t('adminComms.centre.statusesSummary', { memberships: r.memberships_updated, members: r.members_updated, date: r.business_date }) });
      for (const key of ['memberships', 'members', 'member', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
    },
    onError: (error) => toast.error(t('adminComms.centre.statusesFailed'), { description: userMessageForError(error) }),
  });

  const dispatch = useMutation({
    mutationFn: () => api.notifications.dispatchDue(),
    meta: { silentError: true },
    onSuccess: (r) => {
      if (r.disabled) toast.info(t('adminComms.centre.messagingOff'), { description: t('adminComms.centre.messagingOffDescription') });
      else toast.success(t('adminComms.centre.dispatchDone'), { description: t('adminComms.centre.dispatchSummary', { sent: r.sent, failed: r.failed, skipped: r.suppressed }) });
      void qc.invalidateQueries({ queryKey: outboxQueryKey });
    },
  });

  if (!can(user?.role, 'reminders:manage')) {
    return <PermissionDenied description={t('adminComms.centre.denied')} backTo="/admin" />;
  }

  const live = integrations.data && [integrations.data.whatsapp, integrations.data.email].some((c) => c.configured && c.enabled && c.mode === 'live');

  function setTab(value: string) {
    const next = new URLSearchParams();
    if (value !== 'outbox') next.set('tab', value);
    setParams(next, { replace: true });
  }

  return (
    <div>
      <PageHeader
        title={t('adminComms.centre.title')}
        description={t('adminComms.centre.description')}
        actions={<>
          <Button variant="ghost" onClick={() => refreshStatuses.mutate()} loading={refreshStatuses.isPending} loadingText={t('adminComms.centre.refreshing')} disabled={!online}
            leftIcon={<RefreshCw aria-hidden className="size-4" />}>{t('adminComms.centre.refreshStatuses')}</Button>
          <Button variant="secondary" onClick={() => runScheduler.mutate()} loading={runScheduler.isPending} loadingText={t('adminComms.centre.running')} disabled={!online || dispatch.isPending}
            leftIcon={<CalendarClock aria-hidden className="size-4" />}>{t('adminComms.centre.runScheduler')}</Button>
          <Button onClick={() => setConfirmDispatch(true)} disabled={!online || runScheduler.isPending || dispatch.isPending} loading={dispatch.isPending} loadingText={t('adminComms.centre.sending')}
            leftIcon={<Send aria-hidden className="size-4" />}>{t('adminComms.centre.dispatchDue')}</Button>
        </>}
      />
      <MessagingBanner />

      <Tabs label={t('adminComms.centre.sectionsLabel')} value={tab} onValueChange={setTab} items={TABS.map((x) => ({ value: x.value, label: t(`adminComms.centre.tabs.${x.value}`) }))} className="mb-4" />

      {tab === 'outbox' && <OutboxPanel />}
      {tab === 'rules' && <RulesPanel />}
      {tab === 'templates' && <TemplatesPanel />}
      {tab === 'pauses' && <PausesPanel />}
      {tab === 'status' && <IntegrationStatusCard title={t('adminComms.centre.messagingChannels')} />}

      <ConfirmDialog
        open={confirmDispatch}
        onOpenChange={setConfirmDispatch}
        title={t('adminComms.centre.confirmTitle')}
        description={live
          ? t('adminComms.centre.confirmLive')
          : t('adminComms.centre.confirmNotLive')}
        confirmLabel={t('adminComms.centre.confirmLabel')}
        requireReason={false}
        loading={dispatch.isPending}
        onConfirm={async () => {
          try { await dispatch.mutateAsync(); } catch (error) {
            toast.error(t('adminComms.centre.dispatchFailed'), { description: userMessageForError(error) });
            throw error;
          }
        }}
      />
    </div>
  );
}
