import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { PageTitle, Card, StatCard } from '@/components/ui';


export default function StaffHome() {
  const { user } = useAuth();
  const { data: attendance } = useQuery({ queryKey: ['attendance-today'], queryFn: () => api.attendance.today() });
  const { data: tasks } = useQuery({ queryKey: ['tasks'], queryFn: () => api.tasks.list() });
  return (
    <div>
      <PageTitle title={`Hello, ${user?.display_name}`} subtitle="Staff workspace" />
      <div className="grid grid-cols-2 gap-3">
        <StatCard label="Today's check-in" value={attendance?.record ? attendance.record.status : 'Not checked in'} />
        <StatCard label="Open tasks" value={tasks?.filter((t) => t.status === 'open').length ?? 0} />
      </div>
      <Card className="mt-4">
        <h2 className="mb-2 font-display text-lg font-bold">Assigned tasks</h2>
        <div className="space-y-2">
          {(tasks ?? []).slice(0, 10).map((t) => (
            <div key={t.id} className="rounded-xl border border-surface-line p-3 text-sm">
              <div className="font-medium">{t.title}</div>
              <div className="text-xs text-muted">{t.task_type} · due {t.due_date} · {t.status}</div>
            </div>
          ))}
          {!tasks?.length && <div className="text-sm text-muted">No tasks.</div>}
        </div>
      </Card>
    </div>
  );
}
