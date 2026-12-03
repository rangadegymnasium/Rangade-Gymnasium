import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Input, Label } from '@/components/ui';

export default function MemberHealth() {
  const qc = useQueryClient();
  const { data: summary } = useQuery({ queryKey: ['portal-summary'], queryFn: () => api.memberPortal.summary() });
  const memberId = summary?.member.id;
  const { data: history } = useQuery({
    queryKey: ['health', memberId],
    queryFn: () => (memberId ? api.health.list(memberId) : Promise.resolve([])),
    enabled: Boolean(memberId),
  });

  const [form, setForm] = useState({
    injuries: '', physical_limitations: '', allergies: '', ongoing_conditions: '', medical_clearance_note: '',
    emergency_contact_name: summary?.member.emergency_contact_name ?? '',
    emergency_contact_phone: summary?.member.emergency_contact_phone ?? '',
    privacy_acknowledged: false,
  });

  const submit = useMutation({
    mutationFn: () => {
      if (!memberId) throw new Error('No member');
      return api.health.submit(memberId, {
        injuries: form.injuries || undefined,
        physical_limitations: form.physical_limitations || undefined,
        allergies: form.allergies || undefined,
        ongoing_conditions: form.ongoing_conditions || undefined,
        medical_clearance_note: form.medical_clearance_note || undefined,
        emergency_contact_name: form.emergency_contact_name,
        emergency_contact_phone: form.emergency_contact_phone,
        privacy_acknowledged: form.privacy_acknowledged,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['health'] }),
  });

  return (
    <div>
      <PageTitle title="Health declaration" subtitle="Restricted and confidential" />
      <Card className="mb-4">
        <p className="text-xs text-muted">We collect only information needed for safe gym participation. Health details are restricted and never shown in messages or invoices.</p>
      </Card>
      <Card className="mb-4">
        <div className="grid gap-3">
          <div><Label>Injuries</Label><Input value={form.injuries} onChange={(e) => setForm({ ...form, injuries: e.target.value })} /></div>
          <div><Label>Physical limitations</Label><Input value={form.physical_limitations} onChange={(e) => setForm({ ...form, physical_limitations: e.target.value })} /></div>
          <div><Label>Allergies</Label><Input value={form.allergies} onChange={(e) => setForm({ ...form, allergies: e.target.value })} /></div>
          <div><Label>Ongoing conditions</Label><Input value={form.ongoing_conditions} onChange={(e) => setForm({ ...form, ongoing_conditions: e.target.value })} /></div>
          <div><Label>Medical clearance note</Label><Input value={form.medical_clearance_note} onChange={(e) => setForm({ ...form, medical_clearance_note: e.target.value })} /></div>
          <div><Label>Emergency contact</Label><Input value={form.emergency_contact_name} onChange={(e) => setForm({ ...form, emergency_contact_name: e.target.value })} /></div>
          <div><Label>Emergency phone</Label><Input value={form.emergency_contact_phone} onChange={(e) => setForm({ ...form, emergency_contact_phone: e.target.value })} /></div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.privacy_acknowledged} onChange={(e) => setForm({ ...form, privacy_acknowledged: e.target.checked })} />
            I acknowledge the privacy notice.
          </label>
        </div>
        {submit.isError && <div className="mt-3 text-sm text-danger">{(submit.error as Error).message}</div>}
        <div className="mt-4"><Button onClick={() => submit.mutate()} disabled={submit.isPending || !form.privacy_acknowledged}>Submit declaration</Button></div>
      </Card>
      <Card>
        <h2 className="mb-2 font-display text-lg font-bold">History</h2>
        <div className="space-y-2 text-sm">
          {(history ?? []).map((h) => (
            <div key={h.id} className="rounded-xl border border-surface-line p-3">
              <div className="text-xs text-muted">Version {h.version} · {h.submitted_at}</div>
              <div>{h.injuries ?? 'No injuries reported'}</div>
            </div>
          ))}
          {!history?.length && <div className="text-muted">No declarations yet.</div>}
        </div>
      </Card>
    </div>
  );
}
