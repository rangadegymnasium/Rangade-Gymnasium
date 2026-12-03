import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/dates';
import { PageTitle, Card, Empty } from '@/components/ui';

export default function AdminAudit() {
  const [search, setSearch] = useState('');
  const { data } = useQuery({
    queryKey: ['audit', search],
    queryFn: () => api.settings.audit({ search, page_size: 100 }),
  });
  return (
    <div>
      <PageTitle title="Audit log" subtitle="Sensitive actions and changes" />
      <Card className="mb-4">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search audit" className="w-full rounded-xl border border-adminline bg-white px-3 py-2 text-sm" />
      </Card>
      <Card>
        {!data?.rows?.length ? <Empty message="No audit entries." /> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
              <th className="py-2">When</th><th className="py-2">Actor</th><th className="py-2">Action</th><th className="py-2">Entity</th><th className="py-2">Reason</th>
            </tr></thead>
            <tbody>
              {data.rows.map((a) => (
                <tr key={a.id} className="border-b border-adminline/60">
                  <td className="py-2">{formatDateTime(a.created_at)}</td>
                  <td className="py-2">{a.actor_name} ({a.actor_role})</td>
                  <td className="py-2">{a.action}</td>
                  <td className="py-2">{a.entity_type} {a.entity_id}</td>
                  <td className="py-2">{a.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
