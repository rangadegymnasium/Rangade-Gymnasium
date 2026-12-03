import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/dates';
import { PageTitle, Card, Empty } from '@/components/ui';

export default function MemberNotifications() {
  const { data } = useQuery({ queryKey: ['portal-notifications'], queryFn: () => api.memberPortal.notifications() });
  return (
    <div>
      <PageTitle title="Notifications" subtitle="Messages and reminders" />
      <Card>
        {!data?.length ? <Empty message="No notifications." /> : (
          <div className="space-y-2">
            {data.map((n) => (
              <div key={n.id} className="rounded-xl border border-surface-line p-3 text-sm">
                <div className="font-medium">{n.category} · {n.channel}</div>
                <div className="text-xs text-muted">{n.status} · {formatDateTime(n.scheduled_at)}</div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
