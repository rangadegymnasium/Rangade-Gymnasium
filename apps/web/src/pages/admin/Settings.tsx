import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Input, Label } from '@/components/ui';

export default function AdminSettings() {
  const qc = useQueryClient();
  const { data: gym } = useQuery({ queryKey: ['gym'], queryFn: () => api.settings.gym() });
  const { data: integrations } = useQuery({ queryKey: ['integrations'], queryFn: () => api.settings.integrations() });

  const [form, setForm] = useState<null | {
    legal_name: string; display_name: string; address_line1: string; address_line2: string; city: string; state: string; postal_code: string; phone: string; email: string; gst_enabled: boolean; gstin: string; gst_rate_bps: number; invoice_prefix: string;
  }>(null);

  const current = form ?? (gym ? {
    legal_name: gym.legal_name, display_name: gym.display_name, address_line1: gym.address_line1, address_line2: gym.address_line2 ?? '', city: gym.city, state: gym.state, postal_code: gym.postal_code, phone: gym.phone, email: gym.email, gst_enabled: gym.gst_enabled, gstin: gym.gstin ?? '', gst_rate_bps: gym.gst_rate_bps, invoice_prefix: gym.invoice_prefix,
  } : null);

  const save = useMutation({
    mutationFn: () => {
      if (!current) throw new Error('No data');
      return api.settings.updateGym({ ...current, address_line2: current.address_line2 || undefined, gstin: current.gstin || undefined, settings: gym!.settings });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['gym'] }),
  });

  if (!gym || !current) return <div className="text-adminmuted">Loading…</div>;

  return (
    <div>
      <PageTitle title="Settings" subtitle="Gym profile and integration status" />
      <Card className="mb-4">
        <h2 className="mb-3 font-display text-lg font-bold">Gym profile</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Legal name</Label><Input value={current.legal_name} onChange={(e) => setForm({ ...current, legal_name: e.target.value })} /></div>
          <div><Label>Display name</Label><Input value={current.display_name} onChange={(e) => setForm({ ...current, display_name: e.target.value })} /></div>
          <div><Label>Address</Label><Input value={current.address_line1} onChange={(e) => setForm({ ...current, address_line1: e.target.value })} /></div>
          <div><Label>City</Label><Input value={current.city} onChange={(e) => setForm({ ...current, city: e.target.value })} /></div>
          <div><Label>State</Label><Input value={current.state} onChange={(e) => setForm({ ...current, state: e.target.value })} /></div>
          <div><Label>Postal code</Label><Input value={current.postal_code} onChange={(e) => setForm({ ...current, postal_code: e.target.value })} /></div>
          <div><Label>Phone</Label><Input value={current.phone} onChange={(e) => setForm({ ...current, phone: e.target.value })} /></div>
          <div><Label>Email</Label><Input value={current.email} onChange={(e) => setForm({ ...current, email: e.target.value })} /></div>
          <div><Label>Invoice prefix</Label><Input value={current.invoice_prefix} onChange={(e) => setForm({ ...current, invoice_prefix: e.target.value })} /></div>
          <div><Label>GST enabled</Label>
            <select value={String(current.gst_enabled)} onChange={(e) => setForm({ ...current, gst_enabled: e.target.value === 'true' })} className="w-full rounded-xl border border-adminline bg-white px-3 py-2 text-sm">
              <option value="false">No</option>
              <option value="true">Yes</option>
            </select>
          </div>
        </div>
        <div className="mt-4"><Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button></div>
      </Card>
      <Card>
        <h2 className="mb-3 font-display text-lg font-bold">Integrations</h2>
        <pre className="overflow-auto rounded-xl bg-canvas p-3 text-xs">{JSON.stringify(integrations, null, 2)}</pre>
      </Card>
    </div>
  );
}
