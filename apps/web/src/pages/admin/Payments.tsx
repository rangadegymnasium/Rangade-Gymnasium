import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { parseRupeesToMinor, formatINR } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { PageTitle, Card, Button, Input, Label, Select, Empty } from '@/components/ui';

export default function AdminPayments() {
  const qc = useQueryClient();
  const [show, setShow] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [form, setForm] = useState({ membership_id: '', amount: '', mode: 'cash' as const, reference: '', received_at: new Date().toISOString().slice(0, 10) });

  const { data: payments } = useQuery({ queryKey: ['payments'], queryFn: () => api.payments.list({ page_size: 100 }) });
  const { data: memberships } = useQuery({ queryKey: ['memberships-all'], queryFn: () => api.memberships.list({ page_size: 200 }) });

  const selectedMembership = memberships?.rows.find((m) => m.id === form.membership_id);

  async function downloadReceipt(id: string) {
    setReceiptError(null);
    try {
      const receipt = await api.payments.receiptPdf(id);
      const url = URL.createObjectURL(receipt.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = receipt.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setReceiptError(error instanceof Error ? error.message : 'Could not create the payment receipt.');
    }
  }

  const record = useMutation({
    mutationFn: () => {
      const minor = parseRupeesToMinor(form.amount);
      if (minor === null) throw new Error('Invalid amount');
      return api.payments.record({
        member_id: selectedMembership!.member_id,
        membership_id: form.membership_id,
        amount_minor: minor,
        mode: form.mode,
        reference: form.reference || undefined,
        received_at: `${form.received_at}T00:00:00.000Z`,
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['payments'] }); qc.invalidateQueries({ queryKey: ['memberships'] }); setShow(false); },
  });

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <PageTitle title="Payments" subtitle="Record and review payments" />
        <Button onClick={() => setShow(true)}>Record payment</Button>
      </div>
      <Card>
        {!payments?.rows?.length ? <Empty message="No payments." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
                <th className="py-2">Member</th><th className="py-2">Date</th><th className="py-2">Mode</th><th className="py-2">Receipt</th><th className="py-2">Status</th><th className="py-2 text-right">Amount</th><th className="py-2"></th>
              </tr></thead>
              <tbody>
                {payments.rows.map((p) => (
                  <tr key={p.id} className="border-b border-adminline/60">
                    <td className="py-2">{p.member_name} <span className="text-xs text-adminmuted">{p.member_code}</span></td>
                    <td className="py-2">{formatDateTime(p.received_at)}</td>
                    <td className="py-2">{p.mode}</td>
                    <td className="py-2">{p.receipt_no}</td>
                    <td className="py-2">{p.status}</td>
                    <td className="py-2 text-right">{formatINR(p.amount_minor)}</td>
                    <td className="py-2 text-right"><Button variant="ghost" onClick={() => void downloadReceipt(p.id)}>PDF</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {receiptError && <p role="alert" className="mt-3 text-sm text-danger">{receiptError}</p>}

      {show && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6">
            <h2 className="mb-4 font-display text-xl font-bold">Record payment</h2>
            <div className="grid gap-3">
              <div><Label htmlFor="payment-membership">Membership</Label>
                <Select id="payment-membership" value={form.membership_id} onChange={(e) => setForm({ ...form, membership_id: e.target.value })}>
                  <option value="">Select membership</option>
                  {memberships?.rows.map((m) => <option key={m.id} value={m.id}>{m.member_name} · {m.plan_name} · bal {formatINR(m.outstanding_minor)}</option>)}
                </Select>
              </div>
              <div><Label htmlFor="payment-amount">Amount (INR)</Label><Input id="payment-amount" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
              <div><Label htmlFor="payment-mode">Mode</Label>
                <Select id="payment-mode" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as typeof form.mode })}>
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                  <option value="bank_transfer">Bank transfer</option>
                  <option value="other">Other</option>
                </Select>
              </div>
              <div><Label htmlFor="payment-reference">Reference</Label><Input id="payment-reference" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></div>
              <div><Label htmlFor="payment-received-on">Received on</Label><Input id="payment-received-on" type="date" value={form.received_at} onChange={(e) => setForm({ ...form, received_at: e.target.value })} /></div>
            </div>
            {record.isError && <div className="mt-3 text-sm text-danger">{(record.error as Error).message}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShow(false)}>Cancel</Button>
              <Button onClick={() => record.mutate()} disabled={record.isPending || !form.membership_id || !form.amount}>Save</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
