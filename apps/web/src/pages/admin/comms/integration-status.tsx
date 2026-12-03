import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FlaskConical, Mail, MessageCircle, PowerOff } from 'lucide-react';
import { api } from '@/lib/api/client';
import { Card, Chip, ErrorState, Notice, Skeleton } from '@/components/ui';
import type { IntegrationStatus } from '@/types/domain';

export const integrationsQueryKey = ['integrations'] as const;

export function useIntegrations() {
  return useQuery({ queryKey: integrationsQueryKey, queryFn: () => api.settings.integrations(), staleTime: 60_000 });
}

type Channel = IntegrationStatus['whatsapp'];

function channelState(channel: Channel): 'live' | 'test' | 'off' {
  if (!channel.configured || !channel.enabled || channel.mode === 'disabled') return 'off';
  return channel.mode === 'test' ? 'test' : 'live';
}

/**
 * Banner shown on the Reminder Centre when messaging is disabled or in test mode.
 * Shows configuration state only — never keys, tokens or secrets.
 */
export function MessagingBanner() {
  const q = useIntegrations();
  if (q.isPending || q.isError || !q.data) return null;
  const wa = channelState(q.data.whatsapp);
  const em = channelState(q.data.email);
  if (wa === 'live' && em === 'live') return null;
  if (wa === 'off' && em === 'off') {
    return (
      <Notice tone="danger" icon={<PowerOff />} title="Messaging is turned off" className="mb-4">
        Neither WhatsApp nor email is configured and enabled on the server. Reminders can be scheduled and reviewed here, but nothing will be sent to members. Messages due for sending are recorded as skipped.
      </Notice>
    );
  }
  if (wa === 'test' || em === 'test') {
    return (
      <Notice tone="warn" icon={<FlaskConical />} title="Messaging is in test mode" className="mb-4">
        Messages are sent only to the configured test recipient, not to members. Switch to live mode on the server once templates and consent wording are approved.
      </Notice>
    );
  }
  return (
    <Notice tone="warn" icon={<AlertTriangle />} title="One channel is not available" className="mb-4">
      {wa === 'off' ? 'WhatsApp is not configured or is disabled.' : 'Email is not configured or is disabled.'} Messages for that channel will be skipped.
    </Notice>
  );
}

function ChannelRow({ icon, name, channel }: { icon: React.ReactNode; name: string; channel: Channel }) {
  const state = channelState(channel);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3 text-sm">
      <div className="flex items-center gap-3">
        <span aria-hidden className="text-muted [&>svg]:size-5">{icon}</span>
        <div>
          <p className="font-semibold text-fg">{name}</p>
          <p className="text-xs text-muted">Provider: {channel.provider || '—'}{channel.sender ? ` · Sender: ${channel.sender}` : ''}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Chip tone={channel.configured ? 'positive' : 'danger'}>{channel.configured ? 'Configured' : 'Not configured'}</Chip>
        <Chip tone={state === 'live' ? 'positive' : state === 'test' ? 'warn' : 'neutral'}>{state === 'live' ? 'Live' : state === 'test' ? 'Test mode' : 'Off'}</Chip>
        <Chip tone={channel.webhook_verified ? 'positive' : 'neutral'}>{channel.webhook_verified ? 'Delivery updates on' : 'No delivery updates'}</Chip>
      </div>
    </div>
  );
}

/** Integration status card (Settings + Reminder Centre). Secrets are held in Supabase Function Secrets and never shown. */
export function IntegrationStatusCard({ title = 'Integrations' }: { title?: string }) {
  const q = useIntegrations();
  return (
    <Card as="section">
      <h2 className="mb-1 font-display text-lg font-bold text-fg">{title}</h2>
      <p className="mb-3 text-sm text-muted">Provider keys are stored as server secrets and are never shown in the app. Ask your developer to change them.</p>
      {q.isPending ? (
        <div className="space-y-2"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
      ) : q.isError ? (
        <ErrorState compact error={q.error} title="Couldn’t load integration status" onRetry={() => void q.refetch()} retrying={q.isRefetching} />
      ) : (
        <div className="space-y-2">
          <ChannelRow icon={<MessageCircle />} name="WhatsApp" channel={q.data.whatsapp} />
          <ChannelRow icon={<Mail />} name="Email (Resend)" channel={q.data.email} />
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3 text-sm">
            <div className="flex items-center gap-3">
              <CheckCircle2 aria-hidden className="size-5 text-muted" />
              <div>
                <p className="font-semibold text-fg">Database &amp; sign-in</p>
                <p className="text-xs text-muted">Environment: {q.data.supabase.environment}</p>
              </div>
            </div>
            <Chip tone={q.data.supabase.configured ? 'positive' : 'warn'}>{q.data.supabase.configured ? 'Connected' : 'Demo data (not connected)'}</Chip>
          </div>
        </div>
      )}
    </Card>
  );
}
