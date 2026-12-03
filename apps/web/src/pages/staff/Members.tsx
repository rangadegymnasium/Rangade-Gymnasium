import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { PageTitle, Card, Input, Empty } from '@/components/ui';

export default function StaffMembers() {
  const [search, setSearch] = useState('');
  const { data } = useQuery({ queryKey: ['staff-members', search], queryFn: () => api.members.list({ search, page_size: 50 }) });
  return (
    <div>
      <PageTitle title="Members" subtitle="Permitted member lookup" />
      <Card className="mb-4"><Input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} /></Card>
      <Card>
        {!data?.rows?.length ? <Empty message="No members." /> : (
          <div className="space-y-2">
            {data.rows.map((m) => (
              <div key={m.id} className="rounded-xl border border-surface-line p-3 text-sm">
                <div className="font-medium">{m.full_name} <span className="text-xs text-muted">{m.member_code}</span></div>
                <div className="text-xs text-muted">{m.phone} · {m.plan_name ?? 'no plan'} · {m.status}</div>
                <div className="text-xs text-muted">Ends {formatDate(m.membership_end_date)} · {formatINR(m.outstanding_minor)}</div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
