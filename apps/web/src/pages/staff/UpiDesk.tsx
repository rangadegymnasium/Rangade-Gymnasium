import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, QrCode } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { Button, Card, Dialog, EmptyState, ErrorState, ListItem, LoadingState, Notice, PageHeader } from '@/components/ui';
import { DeskOrderDialog } from '@/components/upi/desk-order-dialog';
import { UpiOrderPanel, UpiStatusChip, upiKeys } from '@/components/upi/upi-order-panel';
import { useUpiConfig } from '@/components/upi/use-upi-config';
import type { UpiOrder } from '@/types/upi';

/** /staff/upi: desk UPI orders created by this staff member (create, show QR, enter UTR). Staff cannot verify. */
export default function StaffUpiDesk() {
  const qc = useQueryClient();
  const config = useUpiConfig();
  const [deskOpen, setDeskOpen] = useState(false);
  const [viewing, setViewing] = useState<UpiOrder | null>(null);
  const orders = useQuery({ queryKey: upiKeys.list({ staff: true }), queryFn: () => api.upi.list({ page_size: 30 }) });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader
        title="UPI desk payments"
        description="Show a QR for the exact amount; the owner verifies the payment."
        backTo="/staff"
        backLabel="Home"
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setDeskOpen(true)} disabled={!config.data?.enabled}>New order</Button>}
      />
      {config.data && !config.data.enabled && <Notice tone="info">UPI payments are not set up yet. Ask the gym owner to add the UPI ID in Settings.</Notice>}
      <Notice tone="warn" title="Never confirm a payment yourself">
        Enter the UTR from the customer’s phone. The membership is updated only after the owner checks it in the gym’s UPI account.
      </Notice>
      {orders.isPending ? (
        <LoadingState variant="list" label="Loading orders" />
      ) : orders.isError ? (
        <ErrorState error={orders.error} onRetry={() => void orders.refetch()} retrying={orders.isRefetching} />
      ) : orders.data.rows.length === 0 ? (
        <EmptyState icon={<QrCode />} title="No desk orders yet" description="Create one when a member wants to pay by UPI at the desk." />
      ) : (
        <Card padding="none" className="overflow-hidden">
          <ul className="divide-y divide-line">
            {orders.data.rows.map((order) => (
              <li key={order.id}>
                <ListItem
                  onClick={() => setViewing(order)}
                  title={<>{order.member_name} · <span className="tabular">{formatINR(order.amount_minor)}</span></>}
                  subtitle={<span className="tabular">{order.order_ref} · {formatDateTime(order.created_at)}</span>}
                  trailing={<UpiStatusChip status={order.status} />}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <DeskOrderDialog open={deskOpen} onOpenChange={(open) => { setDeskOpen(open); if (!open) void qc.invalidateQueries({ queryKey: upiKeys.all }); }} />
      <Dialog open={Boolean(viewing)} onOpenChange={(open) => { if (!open) setViewing(null); }} size="lg"
        title={viewing ? `Order ${viewing.order_ref}` : 'Order'} footer={<Button variant="secondary" onClick={() => setViewing(null)}>Close</Button>}>
        {viewing && (
          <UpiOrderPanel order={viewing} audience="desk" bigQr onChanged={setViewing}
            onExpired={() => void qc.invalidateQueries({ queryKey: upiKeys.all })} invoiceHref={null} />
        )}
      </Dialog>
    </div>
  );
}
