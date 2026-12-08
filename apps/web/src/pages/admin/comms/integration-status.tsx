import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FlaskConical, Mail, MessageCircle, PowerOff } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useT } from '@/lib/i18n';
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
  const t = useT();
  if (q.isPending || q.isError || !q.data) return null;
  const wa = channelState(q.data.whatsapp);
  const em = channelState(q.data.email);
  if (wa === 'live' && em === 'live') return null;
  if (wa === 'off' && em === 'off') {
    return (
      <Notice tone="danger" icon={<PowerOff />} title={t('adminComms.channels.offTitle')} className="mb-4">
        {t('adminComms.channels.offBody')}
      </Notice>
    );
  }
  if (wa === 'test' || em === 'test') {
    return (
      <Notice tone="warn" icon={<FlaskConical />} title={t('adminComms.channels.testTitle')} className="mb-4">
        {t('adminComms.channels.testBody')}
      </Notice>
    );
  }
  return (
    <Notice tone="warn" icon={<AlertTriangle />} title={t('adminComms.channels.oneOffTitle')} className="mb-4">
      {wa === 'off' ? t('adminComms.channels.whatsappOff') : t('adminComms.channels.emailOff')}
    </Notice>
  );
}

function ChannelRow({ icon, name, channel }: { icon: React.ReactNode; name: string; channel: Channel }) {
  const state = channelState(channel);
  const t = useT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line p-3 text-sm">
      <div className="flex items-center gap-3">
        <span aria-hidden className="text-muted [&>svg]:size-5">{icon}</span>
        <div>
          <p className="font-semibold text-fg">{name}</p>
          <p className="text-xs text-muted">{t('adminComms.channels.provider', { provider: channel.provider || '—' })}{channel.sender ? ` · ${t('adminComms.channels.sender', { sender: channel.sender })}` : ''}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Chip tone={channel.configured ? 'positive' : 'danger'}>{channel.configured ? t('adminComms.channels.configured') : t('adminComms.channels.notConfigured')}</Chip>
        <Chip tone={state === 'live' ? 'positive' : state === 'test' ? 'warn' : 'neutral'}>{state === 'live' ? t('adminComms.channels.live') : state === 'test' ? t('adminComms.channels.testMode') : t('adminComms.channels.off')}</Chip>
        <Chip tone={channel.webhook_verified ? 'positive' : 'neutral'}>{channel.webhook_verified ? t('adminComms.channels.deliveryOn') : t('adminComms.channels.deliveryOff')}</Chip>
      </div>
    </div>
  );
}

/** Integration status card (Settings + Reminder Centre). Secrets are held in Supabase Function Secrets and never shown. */
export function IntegrationStatusCard({ title }: { title?: string }) {
  const q = useIntegrations();
  const t = useT();
  return (
    <Card as="section">
      <h2 className="mb-1 font-display text-[1.25rem] font-medium leading-tight text-fg">{title ?? t('adminComms.channels.integrations')}</h2>
      <p className="mb-3 text-sm text-muted">{t('adminComms.channels.secretsNote')}</p>
      {q.isPending ? (
        <div className="space-y-2"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
      ) : q.isError ? (
        <ErrorState compact error={q.error} title={t('adminComms.channels.loadFailed')} onRetry={() => void q.refetch()} retrying={q.isRefetching} />
      ) : (
        <div className="space-y-2">
          <ChannelRow icon={<MessageCircle />} name={t('adminComms.shared.whatsapp')} channel={q.data.whatsapp} />
          <ChannelRow icon={<Mail />} name={t('adminComms.channels.emailResend')} channel={q.data.email} />
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line p-3 text-sm">
            <div className="flex items-center gap-3">
              <CheckCircle2 aria-hidden className="size-5 text-muted" />
              <div>
                <p className="font-semibold text-fg">{t('adminComms.channels.database')}</p>
                <p className="text-xs text-muted">{t('adminComms.channels.environment', { env: q.data.supabase.environment })}</p>
              </div>
            </div>
            <Chip tone={q.data.supabase.configured ? 'positive' : 'warn'}>{q.data.supabase.configured ? t('adminComms.channels.connected') : t('adminComms.channels.demoData')}</Chip>
          </div>
        </div>
      )}
    </Card>
  );
}
