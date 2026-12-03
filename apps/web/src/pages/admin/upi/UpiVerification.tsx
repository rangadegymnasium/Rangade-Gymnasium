import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Eye, Plus, Settings2, XCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { formatDateTime, timeAgo } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import {
  Button,
  DataTable,
  DateInput,
  Dialog,
  FilterBar,
  ListItem,
  Notice,
  PageHeader,
  PermissionDenied,
  Select,
  buttonStyles,
  type DataTableColumn,
} from '@/components/ui';
import { DeskOrderDialog } from '@/components/upi/desk-order-dialog';
import { UPI_STATUS_LABEL, UpiOrderPanel, UpiStatusChip, upiKeys } from '@/components/upi/upi-order-panel';
import { RejectUpiDialog, VerifyUpiDialog } from '@/components/upi/verify-dialogs';
import { useUpiConfig } from '@/components/upi/use-upi-config';
import type { UpiOrder, UpiOrderChannel, UpiOrderFilters, UpiOrderStatus } from '@/types/upi';
import { TotalsStrip, useDebouncedUrlSearch, useUrlFilters } from '../finance/shared';

const PAGE_SIZE = 25;
const STATUS_OPTIONS: Array<{ value: UpiOrderFilters['status'] & string; label: string }> = [
  { value: 'submitted', label: UPI_STATUS_LABEL.submitted },
  { value: 'pending', label: UPI_STATUS_LABEL.pending },
  { value: 'open', label: 'Open (awaiting payment or verification)' },
  { value: 'verified', label: UPI_STATUS_LABEL.verified },
  { value: 'rejected', label: UPI_STATUS_LABEL.rejected },
  { value: 'expired', label: UPI_STATUS_LABEL.expired },
  { value: 'cancelled', label: UPI_STATUS_LABEL.cancelled },
  { value: 'all', label: 'All orders' },
];

/** Admin permission check mirroring upi_can_verify(): admins unless verify_upi_payments is switched off. */
export function useCanVerifyUpi(): boolean {
  const { user } = useAuth();
  const flags = (user?.permissions ?? {}) as unknown as Record<string, boolean | undefined>;
  return user?.role === 'admin' && flags.verify_upi_payments !== false;
}

/** /admin/payments/upi: UPI payments awaiting verification + desk orders. */
export default function AdminUpiVerification() {
  const { user } = useAuth();
  const canVerify = useCanVerifyUpi();
  const qc = useQueryClient();
  const config = useUpiConfig();
  const { values, set } = useUrlFilters({ q: '', status: 'submitted', via: 'all', from: '', to: '', page: '1' });
  const [search, setSearch] = useDebouncedUrlSearch(values.q, (q) => set({ q }));
  const page = Math.max(1, Number(values.page) || 1);
  const [deskOpen, setDeskOpen] = useState(false);
  const [viewing, setViewing] = useState<UpiOrder | null>(null);
  const [verifying, setVerifying] = useState<UpiOrder | null>(null);
  const [rejecting, setRejecting] = useState<UpiOrder | null>(null);

  const filters: UpiOrderFilters = {
    status: values.status as UpiOrderFilters['status'],
    search: values.q || undefined,
    created_via: values.via === 'all' ? undefined : (values.via as UpiOrderChannel),
    from: values.from || undefined,
    to: values.to || undefined,
  };
  const list = useQuery({
    queryKey: upiKeys.list({ ...filters, page }),
    queryFn: () => api.upi.list({ ...filters, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: user?.role === 'admin',
    refetchInterval: 60_000,
  });

  if (user?.role !== 'admin') return <PermissionDenied description="UPI verification is for the gym administrator." backTo="/" />;

  const counts = list.data?.counts;
  const activeCount = [values.q, values.from, values.to].filter(Boolean).length + (values.via !== 'all' ? 1 : 0) + (values.status !== 'submitted' ? 1 : 0);
  const clear = () => { set({ q: '', status: 'submitted', via: 'all', from: '', to: '' }); setSearch(''); };

  const actions = (order: UpiOrder) => (
    <div className="flex flex-wrap justify-end gap-1" onClick={(event) => event.stopPropagation()}>
      {order.status === 'submitted' && canVerify && (
        <>
          <Button size="sm" leftIcon={<CheckCircle2 aria-hidden className="size-4" />} onClick={() => setVerifying(order)}>Verify</Button>
          <Button size="sm" variant="outline" leftIcon={<XCircle aria-hidden className="size-4" />} onClick={() => setRejecting(order)}>Reject</Button>
        </>
      )}
      <Button size="sm" variant="ghost" aria-label={`Open order ${order.order_ref}`} onClick={() => setViewing(order)}><Eye aria-hidden className="size-4" /></Button>
    </div>
  );

  const columns: DataTableColumn<UpiOrder>[] = [
    {
      id: 'order', header: 'Order', cell: (o) => (
        <div>
          <div className="font-medium tabular">{o.order_ref}</div>
          <div className="text-xs text-muted">{o.created_via === 'desk' ? 'Desk' : 'Member app'} · {formatDateTime(o.created_at)}</div>
        </div>
      ),
    },
    {
      id: 'member', header: 'Member', cell: (o) => (
        <div>
          <Link to={`/admin/members/${o.member_id}`} className="font-medium hover:underline" onClick={(event) => event.stopPropagation()}>{o.member_name}</Link>
          <div className="text-xs text-muted tabular">{o.member_code}{o.member_phone ? ` · ${o.member_phone}` : ''}</div>
        </div>
      ),
    },
    { id: 'plan', header: 'Plan', hideBelow: 'lg', cell: (o) => <div><div>{o.plan_name}</div><div className="text-xs text-muted">{o.kind === 'renewal' ? 'Renewal' : 'New'}{o.coupon_code ? ` · ${o.coupon_code}` : ''}</div></div> },
    { id: 'amount', header: 'Amount', numeric: true, cell: (o) => <span className="font-semibold tabular">{formatINR(o.amount_minor, { showPaise: true })}</span> },
    { id: 'utr', header: 'UTR', cell: (o) => o.utr ? <span className="font-medium tracking-wider tabular">{o.utr}</span> : <span className="text-muted">—</span> },
    {
      id: 'status', header: 'Status', cell: (o) => (
        <div className="flex flex-col items-start gap-1">
          <UpiStatusChip status={o.status} />
          {o.status === 'submitted' && o.submitted_at && <span className="text-xs text-muted">{timeAgo(o.submitted_at)}</span>}
          {o.status === 'rejected' && o.rejected_reason && <span className="max-w-[16rem] truncate text-xs text-muted" title={o.rejected_reason}>{o.rejected_reason}</span>}
          {o.status === 'verified' && o.invoice_no && <span className="text-xs text-muted tabular">{o.invoice_no}</span>}
        </div>
      ),
    },
    { id: 'actions', header: <span className="sr-only">Actions</span>, cell: actions },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="UPI verification"
        description="Check each UTR against the gym’s UPI app or bank statement before verifying. Nothing is recorded until you verify."
        backTo="/admin/payments"
        backLabel="Payments"
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to="/admin/settings?section=upi" className={buttonStyles({ variant: 'secondary' })}><Settings2 aria-hidden className="size-4" /> UPI settings</Link>
            <Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setDeskOpen(true)} disabled={!config.data?.enabled}>New desk order</Button>
          </div>
        }
      />

      {config.data && !config.data.enabled && (
        <Notice tone="warn" title="UPI payments are switched off">
          Add the gym’s UPI ID and payee name in <Link to="/admin/settings?section=upi" className="font-medium underline">Settings → UPI payments</Link> to accept orders.
        </Notice>
      )}
      {!canVerify && (
        <Notice tone="info" title="View only">You can see UPI orders, but verifying or rejecting needs the “Verify UPI payments” permission.</Notice>
      )}

      <TotalsStrip
        items={[
          { label: 'Awaiting verification', value: counts?.submitted ?? '—', tone: (counts?.submitted ?? 0) > 0 ? 'warn' : 'default' },
          { label: 'Awaiting payment', value: counts?.pending ?? '—' },
          { label: 'Verified', value: counts?.verified ?? '—', tone: 'positive' },
          { label: 'Rejected / expired', value: counts ? counts.rejected + counts.expired : '—' },
        ]}
      />

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: 'Order ref, UTR, member name or ID', label: 'Search UPI orders' }}
        activeCount={activeCount}
        onClear={clear}
      >
        <Select aria-label="Status" value={values.status} onChange={(event) => set({ status: event.target.value })} options={STATUS_OPTIONS} className="sm:w-56" />
        <Select aria-label="Created in" value={values.via} onChange={(event) => set({ via: event.target.value })}
          options={[{ value: 'all', label: 'Member app and desk' }, { value: 'member', label: 'Member app' }, { value: 'desk', label: 'Desk' }]} className="sm:w-48" />
        <DateInput aria-label="Created from" value={values.from} onChange={(event) => set({ from: event.target.value })} className="sm:w-40" />
        <DateInput aria-label="Created to" value={values.to} onChange={(event) => set({ to: event.target.value })} className="sm:w-40" />
      </FilterBar>

      <DataTable
        caption="UPI payment orders"
        columns={columns}
        rows={list.data?.rows}
        getRowId={(o) => o.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        onRowClick={(o) => setViewing(o)}
        emptyTitle={values.status === 'submitted' ? 'No UPI payments awaiting verification' : 'No UPI orders match these filters'}
        emptyDescription={values.status === 'submitted' ? 'New UTRs from members and the desk will appear here.' : 'Try clearing the filters.'}
        pagination={{ page, pageSize: PAGE_SIZE, total: list.data?.total ?? 0, onPageChange: (next) => set({ page: String(next) }) }}
        renderMobileRow={(o) => (
          <ListItem
            onClick={() => setViewing(o)}
            title={<>{o.member_name} · <span className="tabular">{formatINR(o.amount_minor)}</span></>}
            subtitle={<span className="tabular">{o.order_ref}{o.utr ? ` · UTR ${o.utr}` : ''}</span>}
            trailing={<UpiStatusChip status={o.status as UpiOrderStatus} />}
          />
        )}
      />

      <DeskOrderDialog open={deskOpen} onOpenChange={(open) => { setDeskOpen(open); if (!open) void qc.invalidateQueries({ queryKey: upiKeys.all }); }} />
      <VerifyUpiDialog order={verifying} onOpenChange={(open) => { if (!open) setVerifying(null); }} />
      <RejectUpiDialog order={rejecting} onOpenChange={(open) => { if (!open) setRejecting(null); }} />
      <Dialog
        open={Boolean(viewing)}
        onOpenChange={(open) => { if (!open) setViewing(null); }}
        size="lg"
        title={viewing ? `Order ${viewing.order_ref}` : 'Order'}
        footer={
          viewing?.status === 'submitted' && canVerify ? (
            <>
              <Button variant="outline" onClick={() => { setRejecting(viewing); setViewing(null); }}>Reject</Button>
              <Button onClick={() => { setVerifying(viewing); setViewing(null); }}>Verify</Button>
            </>
          ) : <Button variant="secondary" onClick={() => setViewing(null)}>Close</Button>
        }
      >
        {viewing && (
          <UpiOrderPanel
            order={viewing}
            audience="desk"
            bigQr
            onChanged={(next) => setViewing(next)}
            onExpired={() => void qc.invalidateQueries({ queryKey: upiKeys.all })}
            invoiceHref={viewing.invoice_no ? `/admin/invoices?q=${encodeURIComponent(viewing.invoice_no)}` : null}
          />
        )}
      </Dialog>
    </div>
  );
}
