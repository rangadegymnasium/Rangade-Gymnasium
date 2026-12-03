import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Input } from '@/components/ui';

export default function MemberSupport() {
  const qc = useQueryClient();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const { data: tasks } = useQuery({ queryKey: ['tasks'], queryFn: () => api.tasks.list() });

  const renewal = useMutation({ mutationFn: () => api.memberPortal.requestRenewal(message), onSuccess: () => { qc.invalidateQueries({ queryKey: ['tasks'] }); setMessage(''); } });
  const support = useMutation({ mutationFn: () => api.memberPortal.supportRequest(subject, message), onSuccess: () => { qc.invalidateQueries({ queryKey: ['tasks'] }); setSubject(''); setMessage(''); } });

  return (
    <div>
      <PageTitle title="Support" subtitle="Renewal and help requests" />
      <Card className="mb-4">
        <div className="grid gap-3">
          <Input placeholder="Subject (for support)" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <Input placeholder="Message" value={message} onChange={(e) => setMessage(e.target.value)} />
        </div>
        <div className="mt-4 flex gap-2">
          <Button onClick={() => renewal.mutate()} disabled={renewal.isPending || !message}>Request renewal</Button>
          <Button variant="secondary" onClick={() => support.mutate()} disabled={support.isPending || !subject || !message}>Support request</Button>
        </div>
      </Card>
      <Card>
        <h2 className="mb-2 font-display text-lg font-bold">Your requests</h2>
        <div className="space-y-2 text-sm">
          {(tasks ?? []).map((t) => (
            <div key={t.id} className="rounded-xl border border-surface-line p-3">
              <div className="font-medium">{t.title}</div>
              <div className="text-xs text-muted">{t.task_type} · {t.status}</div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
