import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { PageTitle, Card, Button, Input, Label, Empty } from '@/components/ui';
import { Plus } from 'lucide-react';

export default function AdminMembers() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    date_of_birth: '',
    address: '',
    emergency_contact_name: '',
    emergency_contact_phone: '',
    preferred_channel: 'whatsapp' as const,
    joined_on: new Date().toISOString().slice(0, 10),
    create_login: false,
    whatsapp_enabled: false,
    email_enabled: false,
    service_updates: false,
    payment_reminders: false,
    rejoining_marketing: false,
  });

  const { data } = useQuery({
    queryKey: ['members', search],
    queryFn: () => api.members.list({ search, page_size: 50 }),
  });

  const create = useMutation({
    mutationFn: () => api.members.create({
      full_name: form.full_name,
      phone: form.phone,
      email: form.email || undefined,
      date_of_birth: form.date_of_birth || undefined,
      address: form.address || undefined,
      emergency_contact_name: form.emergency_contact_name,
      emergency_contact_phone: form.emergency_contact_phone,
      preferred_channel: form.preferred_channel,
      joined_on: form.joined_on,
      create_login: form.create_login,
      whatsapp_enabled: form.whatsapp_enabled,
      email_enabled: form.email_enabled,
      service_updates: form.service_updates,
      payment_reminders: form.payment_reminders,
      rejoining_marketing: form.rejoining_marketing,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['members'] });
      setShowCreate(false);
    },
  });

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <PageTitle title="Members" subtitle="Register and manage members" />
        <Button onClick={() => setShowCreate(true)}><Plus size={16} /> New member</Button>
      </div>

      <Card className="mb-4">
        <Input placeholder="Search by name, mobile or member ID" value={search} onChange={(e) => setSearch(e.target.value)} />
      </Card>

      <Card>
        {!data?.rows?.length ? <Empty message="No members found." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-adminline text-left text-xs text-adminmuted">
                  <th className="py-2">Member</th>
                  <th className="py-2">Phone</th>
                  <th className="py-2">Plan</th>
                  <th className="py-2">Status</th>
                  <th className="py-2">Ends</th>
                  <th className="py-2 text-right">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((m) => (
                  <tr key={m.id} className="border-b border-adminline/60">
                    <td className="py-2">
                      <Link to={`/admin/members/${m.id}`} className="font-medium text-adminink hover:underline">{m.full_name}</Link>
                      <div className="text-xs text-adminmuted">{m.member_code}</div>
                    </td>
                    <td className="py-2">{m.phone}</td>
                    <td className="py-2">{m.plan_name ?? '—'}</td>
                    <td className="py-2">{m.status}</td>
                    <td className="py-2">{formatDate(m.membership_end_date)}</td>
                    <td className="py-2 text-right">{formatINR(m.outstanding_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6">
            <h2 className="mb-4 font-display text-xl font-bold">New member</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="member-full-name">Full name</Label><Input id="member-full-name" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
              <div><Label htmlFor="member-phone">Phone</Label><Input id="member-phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label htmlFor="member-email">Email</Label><Input id="member-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div><Label htmlFor="member-joined-on">Joined on</Label><Input id="member-joined-on" type="date" value={form.joined_on} onChange={(e) => setForm({ ...form, joined_on: e.target.value })} /></div>
              <div><Label htmlFor="member-date-of-birth">Date of birth (optional)</Label><Input id="member-date-of-birth" type="date" value={form.date_of_birth} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} /></div>
              <div><Label htmlFor="member-address">Address (optional)</Label><Input id="member-address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
              <div><Label htmlFor="member-emergency-contact">Emergency contact</Label><Input id="member-emergency-contact" value={form.emergency_contact_name} onChange={(e) => setForm({ ...form, emergency_contact_name: e.target.value })} /></div>
              <div><Label htmlFor="member-emergency-phone">Emergency phone</Label><Input id="member-emergency-phone" value={form.emergency_contact_phone} onChange={(e) => setForm({ ...form, emergency_contact_phone: e.target.value })} /></div>
            </div>
            <section className="mt-4 rounded-lg border border-adminline p-3" aria-labelledby="member-consent-heading">
              <h3 id="member-consent-heading" className="mb-2 text-sm font-semibold">Optional communication consent</h3>
              <p className="mb-3 text-xs text-adminmuted">Leave unchecked unless the member has clearly agreed. These choices can be changed later.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex items-start gap-2 text-sm"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={form.whatsapp_enabled} onChange={(e) => setForm({ ...form, whatsapp_enabled: e.target.checked })} />WhatsApp messages</label>
                <label className="flex items-start gap-2 text-sm"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={form.email_enabled} onChange={(e) => setForm({ ...form, email_enabled: e.target.checked })} />Email messages</label>
                <label className="flex items-start gap-2 text-sm"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={form.service_updates} onChange={(e) => setForm({ ...form, service_updates: e.target.checked })} />Service updates and receipts</label>
                <label className="flex items-start gap-2 text-sm"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={form.payment_reminders} onChange={(e) => setForm({ ...form, payment_reminders: e.target.checked })} />Payment reminders</label>
                <label className="flex items-start gap-2 text-sm sm:col-span-2"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={form.rejoining_marketing} onChange={(e) => setForm({ ...form, rejoining_marketing: e.target.checked })} />Optional rejoining and promotional messages</label>
              </div>
            </section>
            <label className="mt-3 flex items-start gap-2 text-sm"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={form.create_login} disabled={!form.email.trim()} onChange={(e) => setForm({ ...form, create_login: e.target.checked })} />Create a member portal login and send an activation email</label>
            {create.isError && <div className="mt-3 text-sm text-danger">{(create.error as Error).message}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={() => create.mutate()} disabled={create.isPending}>Create</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
