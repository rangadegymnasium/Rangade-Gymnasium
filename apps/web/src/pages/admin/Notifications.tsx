import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, RefreshCw, Send } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { can } from '@/lib/permissions';
import { useAuth } from '@/app/auth-context';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, ConfirmDialog, PageHeader, PermissionDenied, Tabs, toast } from '@/components/ui';
import { IntegrationStatusCard, MessagingBanner, useIntegrations } from './comms/integration-status';
import { OutboxPanel, outboxQueryKey } from './comms/outbox-panel';
import { RulesPanel } from './comms/rules-panel';
import { TemplatesPanel } from './comms/templates-panel';
import { PausesPanel } from './comms/pauses-panel';

const TABS = [
  { value: 'outbox', label: 'Message log' },
  { value: 'rules', label: 'Reminder rules' },
  { value: 'templates', label: 'Templates' },
  { value: 'pauses', label: 'Paused members' },
  { value: 'status', label: 'Channel status' },
] as const;
type TabValue = (typeof TABS)[number]['value'];

/** Reminder Centre (DSD 7.2, PRD 7, TSD 9.4). */
export default function AdminNotifications() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const integrations = useIntegrations();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: TabValue = TABS.some((t) => t.value === tabParam) ? (tabParam as TabValue) : 'outbox';
  const [confirmDispatch, setConfirmDispatch] = useState(false);

  const runScheduler = useMutation({
    mutationFn: () => api.notifications.runScheduler(),
    meta: { silentError: true },
    onSuccess: (r) => {
      const followUps = r.tasks_created ? ` · ${r.tasks_created} follow-up tasks` : '';
      toast.success('Scheduler finished', { description: `Queued ${r.queued} · cancelled ${r.cancelled} · skipped ${r.suppressed}${followUps}` });
      void qc.invalidateQueries({ queryKey: outboxQueryKey });
      if (r.tasks_created) void qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (error) => toast.error('Scheduler could not run', { description: userMessageForError(error) }),
  });

  // Re-derives stored membership/member statuses (normally done by the daily cron job).
  const refreshStatuses = useMutation({
    mutationFn: () => api.notifications.refreshStatuses(),
    meta: { silentError: true },
    onSuccess: (r) => {
      toast.success('Statuses refreshed', { description: `${r.memberships_updated} memberships and ${r.members_updated} members updated for ${r.business_date}` });
      for (const key of ['memberships', 'members', 'member', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
    },
    onError: (error) => toast.error('Statuses could not be refreshed', { description: userMessageForError(error) }),
  });

  const dispatch = useMutation({
    mutationFn: () => api.notifications.dispatchDue(),
    meta: { silentError: true },
    onSuccess: (r) => {
      if (r.disabled) toast.info('Messaging is switched off', { description: 'Nothing was sent. Turn on a channel in Channel status first.' });
      else toast.success('Dispatch finished', { description: `Sent ${r.sent} · failed ${r.failed} · skipped ${r.suppressed}` });
      void qc.invalidateQueries({ queryKey: outboxQueryKey });
    },
  });

  if (!can(user?.role, 'reminders:manage')) {
    return <PermissionDenied description="Only the gym owner or an admin can manage reminders." backTo="/admin" />;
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
        title="Reminder centre"
        description="Reminder schedule, message templates and delivery history"
        actions={<>
          <Button variant="ghost" onClick={() => refreshStatuses.mutate()} loading={refreshStatuses.isPending} loadingText="Refreshing…" disabled={!online}
            leftIcon={<RefreshCw aria-hidden className="size-4" />}>Refresh statuses</Button>
          <Button variant="secondary" onClick={() => runScheduler.mutate()} loading={runScheduler.isPending} loadingText="Running…" disabled={!online || dispatch.isPending}
            leftIcon={<CalendarClock aria-hidden className="size-4" />}>Run scheduler now</Button>
          <Button onClick={() => setConfirmDispatch(true)} disabled={!online || runScheduler.isPending || dispatch.isPending} loading={dispatch.isPending} loadingText="Sending…"
            leftIcon={<Send aria-hidden className="size-4" />}>Dispatch due</Button>
        </>}
      />
      <MessagingBanner />

      <Tabs label="Reminder centre sections" value={tab} onValueChange={setTab} items={TABS.map((t) => ({ value: t.value, label: t.label }))} className="mb-4" />

      {tab === 'outbox' && <OutboxPanel />}
      {tab === 'rules' && <RulesPanel />}
      {tab === 'templates' && <TemplatesPanel />}
      {tab === 'pauses' && <PausesPanel />}
      {tab === 'status' && <IntegrationStatusCard title="Messaging channels" />}

      <ConfirmDialog
        open={confirmDispatch}
        onOpenChange={setConfirmDispatch}
        title="Send messages that are due now?"
        description={live
          ? 'Scheduled messages whose time has passed will be sent to members through the live channels. Each message is checked again for payment, pause and opt-out before sending.'
          : 'Messaging is not live, so due messages will be skipped or sent only to the test recipient.'}
        confirmLabel="Dispatch due messages"
        requireReason={false}
        loading={dispatch.isPending}
        onConfirm={async () => {
          try { await dispatch.mutateAsync(); } catch (error) {
            toast.error('Dispatch could not run', { description: userMessageForError(error) });
            throw error;
          }
        }}
      />
    </div>
  );
}
