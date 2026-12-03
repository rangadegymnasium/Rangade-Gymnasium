import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { PageTitle, Card, Button, Empty } from '@/components/ui';

export default function AdminInvoices() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('all');
  const { data } = useQuery({
    queryKey: ['invoices', status],
    queryFn: () => api.invoices.list({ status: status as never, page_size: 100 }),
  });

  async function download(id: string) {
    const result = await api.invoices.pdf(id);
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = result.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.invoices.cancel(id, reason),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['invoices'] }),
  });

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <PageTitle title="Invoices" subtitle="Issued invoices and receipts" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-xl border border-adminline bg-white px-3 py-2 text-sm">
          <option value="all">All</option>
          <option value="finalised">Finalised</option>
          <option value="draft">Draft</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>
      <Card>
        {!data?.rows?.length ? <Empty message="No invoices." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
                <th className="py-2">Invoice</th><th className="py-2">Member</th><th className="py-2">Date</th><th className="py-2">Status</th><th className="py-2 text-right">Total</th><th className="py-2 text-right">Balance</th><th className="py-2"></th>
              </tr></thead>
              <tbody>
                {data.rows.map((inv) => (
                  <tr key={inv.id} className="border-b border-adminline/60">
                    <td className="py-2 font-medium">{inv.invoice_no}</td>
                    <td className="py-2">{inv.member_name_snapshot}</td>
                    <td className="py-2">{formatDate(inv.invoice_date)}</td>
                    <td className="py-2">{inv.status}</td>
                    <td className="py-2 text-right">{formatINR(inv.total_minor)}</td>
                    <td className="py-2 text-right">{formatINR(inv.balance_minor)}</td>
                    <td className="py-2 text-right">
                      <Button variant="ghost" onClick={() => download(inv.id)}>PDF</Button>
                      {inv.status === 'finalised' && (
                        <Button variant="danger" onClick={() => {
                          const reason = window.prompt('Cancellation reason');
                          if (reason) cancel.mutate({ id: inv.id, reason });
                        }}>Cancel</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
