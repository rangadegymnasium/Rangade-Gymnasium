import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { PageTitle, Card, Button, Empty } from '@/components/ui';

export default function MemberPayments() {
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const { data: payments } = useQuery({ queryKey: ['portal-payments'], queryFn: () => api.memberPortal.payments() });
  const { data: invoices } = useQuery({ queryKey: ['portal-invoices'], queryFn: () => api.memberPortal.invoices() });

  async function download(id: string) {
    const result = await api.invoices.pdf(id);
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement('a');
    a.href = url; a.download = result.filename; a.click();
    URL.revokeObjectURL(url);
  }

  async function downloadReceipt(id: string) {
    setReceiptError(null);
    try {
      const result = await api.payments.receiptPdf(id);
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setReceiptError(error instanceof Error ? error.message : 'Could not create the payment receipt.');
    }
  }

  return (
    <div>
      <PageTitle title="Payments" subtitle="Payment history and receipts" />
      <Card className="mb-4">
        <h2 className="mb-2 font-display text-lg font-bold">Payments</h2>
        {!payments?.length ? <Empty message="No payments." /> : (
          <div className="space-y-2">
            {payments.map((p) => (
              <div key={p.id} className="flex justify-between border-b border-surface-line py-2 text-sm">
                <div>{formatDateTime(p.received_at)} · {p.mode} · {p.receipt_no}</div>
                <div className="flex items-center gap-2">{formatINR(p.amount_minor)}<Button variant="ghost" onClick={() => void downloadReceipt(p.id)}>Receipt PDF</Button></div>
              </div>
            ))}
          </div>
        )}
      </Card>
      {receiptError && <p role="alert" className="mb-4 text-sm text-danger">{receiptError}</p>}
      <Card>
        <h2 className="mb-2 font-display text-lg font-bold">Invoices</h2>
        {!invoices?.length ? <Empty message="No invoices." /> : (
          <div className="space-y-2">
            {invoices.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between border-b border-surface-line py-2 text-sm">
                <div>{inv.invoice_no} · {formatDateTime(inv.created_at)}</div>
                <div className="flex items-center gap-2">
                  <span>{formatINR(inv.total_minor)}</span>
                  <Button variant="ghost" onClick={() => download(inv.id)}>PDF</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
