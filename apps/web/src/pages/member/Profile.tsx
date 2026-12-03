import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Input, Label } from '@/components/ui';

export default function MemberProfile() {
  const qc = useQueryClient();
  const { data: summary } = useQuery({ queryKey: ['portal-summary'], queryFn: () => api.memberPortal.summary() });
  const member = summary?.member;
  const [preferences, setPreferences] = useState<{
    whatsapp_enabled: boolean;
    email_enabled: boolean;
    service_updates: boolean;
    payment_reminders: boolean;
    rejoining_marketing: boolean;
  } | null>(null);
  const [form, setForm] = useState<{ email: string; address: string; emergency_contact_name: string; emergency_contact_phone: string; preferred_channel: 'whatsapp' | 'email' | 'sms' | 'none' } | null>(null);
  const current = form ?? (member ? {
    email: member.email ?? '',
    address: member.address ?? '',
    emergency_contact_name: member.emergency_contact_name,
    emergency_contact_phone: member.emergency_contact_phone,
    preferred_channel: member.preferred_channel,
  } : null);

  const update = useMutation({
    mutationFn: () => {
      if (!current) throw new Error('No data');
      return api.memberPortal.updateProfile(current);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['portal-summary'] }),
  });

  const updatePrefs = useMutation({
    mutationFn: (input: { whatsapp_enabled: boolean; email_enabled: boolean; service_updates: boolean; payment_reminders: boolean; rejoining_marketing: boolean }) =>
      api.memberPortal.updatePreferences(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['portal-summary'] }),
  });

  const currentPreferences = preferences ?? summary?.preferences ?? (member ? {
    whatsapp_enabled: member.preferred_channel === 'whatsapp',
    email_enabled: Boolean(member.email),
    service_updates: true,
    payment_reminders: true,
    rejoining_marketing: false,
  } : null);

  if (!member || !current) return <div className="text-muted">Loading…</div>;

  return (
    <div>
      <PageTitle title="Profile" subtitle="Permitted contact details" />
      <Card className="mb-4">
        <div className="grid gap-3">
          <div><Label>Email</Label><Input value={current.email} onChange={(e) => setForm({ ...current, email: e.target.value })} /></div>
          <div><Label>Address</Label><Input value={current.address} onChange={(e) => setForm({ ...current, address: e.target.value })} /></div>
          <div><Label>Emergency contact</Label><Input value={current.emergency_contact_name} onChange={(e) => setForm({ ...current, emergency_contact_name: e.target.value })} /></div>
          <div><Label>Emergency phone</Label><Input value={current.emergency_contact_phone} onChange={(e) => setForm({ ...current, emergency_contact_phone: e.target.value })} /></div>
          <div><Label>Preferred channel</Label>
            <select value={current.preferred_channel} onChange={(e) => setForm({ ...current, preferred_channel: e.target.value as typeof current.preferred_channel })} className="w-full rounded-xl border border-surface-line bg-ink px-3 py-2 text-sm">
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
              <option value="none">None</option>
            </select>
          </div>
        </div>
        {update.isError && <p role="alert" className="mt-3 text-sm text-danger">{(update.error as Error).message}</p>}
        {update.isSuccess && <p role="status" className="mt-3 text-sm text-muted">Profile saved.</p>}
        <div className="mt-4"><Button onClick={() => update.mutate()} disabled={update.isPending}>{update.isPending ? 'Saving…' : 'Save profile'}</Button></div>
      </Card>
      <Card>
        <h2 className="mb-3 font-display text-lg font-bold">Notification preferences</h2>
        {currentPreferences && <div className="space-y-3 text-sm">
          <p className="text-muted">Choose the channels and messages you agree to receive. You can turn these off at any time.</p>
          {([
            ['whatsapp_enabled', 'WhatsApp messages'],
            ['email_enabled', 'Email messages'],
            ['service_updates', 'Membership and service updates'],
            ['payment_reminders', 'Payment reminders'],
            ['rejoining_marketing', 'Optional membership rejoining offers'],
          ] as const).map(([key, label]) => (
            <label key={key} className="flex items-center gap-3">
              <input type="checkbox" checked={currentPreferences[key]} onChange={(event) => setPreferences({ ...currentPreferences, [key]: event.target.checked })} />
              <span>{label}</span>
            </label>
          ))}
        </div>}
        {updatePrefs.isError && <p role="alert" className="mt-3 text-sm text-danger">{(updatePrefs.error as Error).message}</p>}
        {updatePrefs.isSuccess && <p role="status" className="mt-3 text-sm text-muted">Preferences saved.</p>}
        <div className="mt-4"><Button onClick={() => currentPreferences && updatePrefs.mutate(currentPreferences)} disabled={!currentPreferences || updatePrefs.isPending}>{updatePrefs.isPending ? 'Saving…' : 'Save preferences'}</Button></div>
      </Card>
    </div>
  );
}
