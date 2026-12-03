import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Input, Label, Empty } from '@/components/ui';

export default function AdminStaff() {
  const qc = useQueryClient();
  const [show, setShow] = useState(false);
  const [form, setForm] = useState({ full_name: '', phone: '', email: '', designation: '', joining_date: new Date().toISOString().slice(0, 10), create_login: true });
  const { data: staff } = useQuery({ queryKey: ['staff'], queryFn: () => api.staff.list() });
  const create = useMutation({
    mutationFn: () => api.staff.create(form),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['staff'] }); setShow(false); },
  });
  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <PageTitle title="Staff" subtitle="Staff profiles and accounts" />
        <Button onClick={() => setShow(true)}>Add staff</Button>
      </div>
      <Card>
        {!staff?.length ? <Empty message="No staff." /> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
              <th className="py-2">Name</th><th className="py-2">Code</th><th className="py-2">Designation</th><th className="py-2">Status</th><th className="py-2">Today</th>
            </tr></thead>
            <tbody>
              {staff.map((s) => (
                <tr key={s.id} className="border-b border-adminline/60">
                  <td className="py-2">{s.full_name}</td>
                  <td className="py-2">{s.staff_code}</td>
                  <td className="py-2">{s.designation}</td>
                  <td className="py-2">{s.employment_status}</td>
                  <td className="py-2">{s.today_attendance ? s.today_attendance.status : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {show && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6">
            <h2 className="mb-4 font-display text-xl font-bold">Add staff</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label>Full name</Label><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
              <div><Label>Phone</Label><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label>Email</Label><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div><Label>Designation</Label><Input value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} /></div>
              <div><Label>Joining date</Label><Input type="date" value={form.joining_date} onChange={(e) => setForm({ ...form, joining_date: e.target.value })} /></div>
            </div>
            {create.isError && <div className="mt-3 text-sm text-danger">{(create.error as Error).message}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShow(false)}>Cancel</Button>
              <Button onClick={() => create.mutate()} disabled={create.isPending}>Create</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
