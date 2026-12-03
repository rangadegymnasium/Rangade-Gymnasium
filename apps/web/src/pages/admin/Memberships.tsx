import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { PageTitle, Card, Button, Input, Label, Select, Empty } from '@/components/ui';

export default function AdminMemberships() {
  const qc = useQueryClient();
  const [show, setShow] = useState(false);
  const [form, setForm] = useState({ member_id: '', plan_id: '', start_date: new Date().toISOString().slice(0, 10), discount_minor: 0 });

  const { data: memberships } = useQuery({ queryKey: ['memberships'], queryFn: () => api.memberships.list({ page_size: 100 }) });
  const { data: members } = useQuery({ queryKey: ['members-all'], queryFn: () => api.members.list({ page_size: 200 }) });
  const { data: plans } = useQuery({ queryKey: ['plans'], queryFn: () => api.plans.list() });

  const create = useMutation({
    mutationFn: () => api.memberships.create({
      member_id: form.member_id,
      plan_id: form.plan_id,
      start_date: form.start_date,
      discount_minor: form.discount_minor,
      create_invoice: true,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['memberships'] }); setShow(false); },
  });

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <PageTitle title="Memberships" subtitle="Assign plans and manage periods" />
        <Button onClick={() => setShow(true)}>New membership</Button>
      </div>
      <Card>
        {!memberships?.rows?.length ? <Empty message="No memberships." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
                <th className="py-2">Member</th><th className="py-2">Plan</th><th className="py-2">Start</th><th className="py-2">End</th><th className="py-2">Status</th><th className="py-2 text-right">Total</th><th className="py-2 text-right">Balance</th>
              </tr></thead>
              <tbody>
                {memberships.rows.map((m) => (
                  <tr key={m.id} className="border-b border-adminline/60">
                    <td className="py-2">{m.member_name} <span className="text-xs text-adminmuted">{m.member_code}</span></td>
                    <td className="py-2">{m.plan_name}</td>
                    <td className="py-2">{formatDate(m.start_date)}</td>
                    <td className="py-2">{formatDate(m.end_date)}</td>
                    <td className="py-2">{m.effective_status}</td>
                    <td className="py-2 text-right">{formatINR(m.total_minor)}</td>
                    <td className="py-2 text-right">{formatINR(m.outstanding_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {show && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6">
            <h2 className="mb-4 font-display text-xl font-bold">New membership</h2>
            <div className="grid gap-3">
              <div><Label htmlFor="membership-member">Member</Label>
                <Select id="membership-member" value={form.member_id} onChange={(e) => setForm({ ...form, member_id: e.target.value })}>
                  <option value="">Select member</option>
                  {members?.rows.map((m) => <option key={m.id} value={m.id}>{m.full_name} ({m.member_code})</option>)}
                </Select>
              </div>
              <div><Label htmlFor="membership-plan">Plan</Label>
                <Select id="membership-plan" value={form.plan_id} onChange={(e) => setForm({ ...form, plan_id: e.target.value })}>
                  <option value="">Select plan</option>
                  {plans?.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatINR(p.price_minor)}</option>)}
                </Select>
              </div>
              <div><Label htmlFor="membership-start-date">Start date</Label><Input id="membership-start-date" type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} /></div>
              <div><Label htmlFor="membership-discount">Discount (paise)</Label><Input id="membership-discount" type="number" value={form.discount_minor} onChange={(e) => setForm({ ...form, discount_minor: Number(e.target.value) })} /></div>
            </div>
            {create.isError && <div className="mt-3 text-sm text-danger">{(create.error as Error).message}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShow(false)}>Cancel</Button>
              <Button onClick={() => create.mutate()} disabled={create.isPending || !form.member_id || !form.plan_id}>Create</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
