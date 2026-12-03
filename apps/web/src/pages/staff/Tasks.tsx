import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Empty } from '@/components/ui';

export default function StaffTasks() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['tasks'], queryFn: () => api.tasks.list() });
  const update = useMutation({ mutationFn: ({ id, status }: { id: string; status: 'open' | 'in_progress' | 'completed' | 'cancelled' | 'escalated' }) => api.tasks.updateStatus(id, status), onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }) });
  return (
    <div>
      <PageTitle title="Tasks" subtitle="Follow-ups and support requests" />
      <Card>
        {!data?.length ? <Empty message="No tasks." /> : (
          <div className="space-y-2">
            {data.map((t) => (
              <div key={t.id} className="rounded-xl border border-surface-line p-3 text-sm">
                <div className="font-medium">{t.title}</div>
                <div className="text-xs text-muted">{t.task_type} · {t.status} · due {t.due_date}</div>
                <div className="mt-2 flex gap-2">
                  <Button variant="secondary" onClick={() => update.mutate({ id: t.id, status: 'completed' })}>Complete</Button>
                  <Button variant="ghost" onClick={() => update.mutate({ id: t.id, status: 'in_progress' })}>Start</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
