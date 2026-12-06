import { useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { canSendWhatsapp } from '@/lib/whatsapp';
import { useT } from '@/lib/i18n';
import { MetricCard } from '@/components/ui';

export const whatsappQueueKey = ['whatsapp-queue'] as const;

/**
 * Dashboard counter for the own-number WhatsApp queue. Renders nothing for people who cannot
 * send, when the gym is not in own_click mode, or when the counter cannot be loaded.
 */
export function WhatsappQueueMetric({ to, className }: { to: string; className?: string }) {
  const t = useT();
  const { user } = useAuth();
  const allowed = canSendWhatsapp(user);
  const summary = useQuery({
    queryKey: [...whatsappQueueKey, 'summary'],
    queryFn: () => api.whatsapp.summary(),
    enabled: allowed,
    refetchInterval: 120_000,
    retry: 1,
  });
  if (!allowed || summary.isError) return null;
  const data = summary.data;
  if (data && (!data.can_send || data.mode !== 'own_click')) return null;
  return (
    <MetricCard
      label={t('shared.whatsapp.queueLabel')}
      value={data?.total ?? 0}
      unit={t('shared.whatsapp.queueUnit')}
      icon={<MessageCircle aria-hidden />}
      tone={(data?.overdue ?? 0) > 0 ? 'warn' : 'info'}
      hint={data ? (data.overdue > 0 ? t('shared.whatsapp.queueEarlier', { count: data.overdue }) : t('shared.whatsapp.queueReady')) : undefined}
      to={to}
      linkLabel={t('shared.whatsapp.queueOpen')}
      loading={summary.isPending}
      className={className}
    />
  );
}
