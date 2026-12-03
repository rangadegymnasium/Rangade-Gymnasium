import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, gymToday } from '@/lib/dates';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { Avatar, Button, Dialog, EmptyState, ErrorState, Input, ListItem, RadioGroup, Skeleton } from '@/components/ui';
import type { MemberListItem } from '@/types/domain';
import type { UpiOrder, UpiOrderKind } from '@/types/upi';
import { PlanCheckout, renewalStartHint } from './plan-checkout';
import { UpiOrderPanel } from './upi-order-panel';

function MemberPicker({ onPick }: { onPick: (member: MemberListItem) => void }) {
  const [text, setText] = useState('');
  const search = useDebouncedValue(text.trim(), 300);
  const members = useQuery({
    queryKey: ['upi', 'member-search', search],
    queryFn: () => api.members.list({ search, page_size: 8, sort: 'name' }),
    enabled: search.length >= 2,
  });
  return (
    <div className="space-y-3">
      <Input
        label="Find the member"
        leftAdornment={<Search aria-hidden className="size-4" />}
        placeholder="Name, mobile or member ID"
        value={text}
        onChange={(event) => setText(event.target.value)}
        autoFocus
        hint="Type at least 2 characters"
      />
      {search.length < 2 ? null : members.isPending ? (
        <div role="status" className="space-y-2"><span className="sr-only">Searching…</span>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : members.isError ? (
        <ErrorState compact error={members.error} onRetry={() => void members.refetch()} />
      ) : members.data.rows.length === 0 ? (
        <EmptyState compact title="No member found" description="Register the member first, then create the order." />
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line">
          {members.data.rows.map((member) => (
            <li key={member.id}>
              <ListItem
                onClick={() => onPick(member)}
                leading={<Avatar name={member.full_name} size="sm" />}
                title={member.full_name}
                subtitle={<span className="tabular">{member.member_code} · {member.phone}{member.plan_name ? ` · ${member.plan_name} until ${formatDate(member.membership_end_date)}` : ''}</span>}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface DeskOrderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-selected member (e.g. from a member page). */
  member?: MemberListItem | null;
}

/** Front desk: pick member + plan + coupon, then show a big QR to the customer. */
export function DeskOrderDialog({ open, onOpenChange, member: preset = null }: DeskOrderDialogProps) {
  const [member, setMember] = useState<MemberListItem | null>(preset);
  const [kind, setKind] = useState<UpiOrderKind>(preset?.membership_end_date ? 'renewal' : 'new');
  const [order, setOrder] = useState<UpiOrder | null>(null);

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setOrder(null);
      setMember(preset);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      size="lg"
      title={order ? `Show this QR to ${order.member_name}` : 'New desk UPI order'}
      description={order ? 'The customer scans it with any UPI app. Enter the UTR from their phone once they have paid.' : 'Creates a payment order with a dynamic UPI QR for the exact amount.'}
      footer={<Button variant="secondary" onClick={() => close(false)}>{order ? 'Done' : 'Cancel'}</Button>}
    >
      {order ? (
        <UpiOrderPanel order={order} audience="desk" bigQr onChanged={setOrder} invoiceHref={null} />
      ) : !member ? (
        <MemberPicker onPick={(picked) => { setMember(picked); setKind(picked.membership_end_date ? 'renewal' : 'new'); }} />
      ) : (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface-sunken p-3">
            <div className="min-w-0">
              <p className="truncate font-medium">{member.full_name}</p>
              <p className="truncate text-sm text-muted tabular">{member.member_code} · {member.phone}</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setMember(null)}>Change</Button>
          </div>
          <RadioGroup
            name="desk-kind"
            label="Order type"
            required
            value={kind}
            onChange={(value) => setKind(value as UpiOrderKind)}
            options={[
              { value: 'renewal', label: 'Renewal', description: member.membership_end_date ? `Current plan ends ${formatDate(member.membership_end_date)}` : 'Needs an earlier membership', disabled: !member.membership_end_date },
              { value: 'new', label: 'New membership', description: 'Starts today' },
            ]}
          />
          <PlanCheckout
            key={`${member.id}-${kind}`}
            memberId={member.id}
            kind={kind}
            startHint={kind === 'renewal' ? renewalStartHint(member.membership_end_date, gymToday()) : null}
            submitLabel="Create order and show QR"
            onCreated={setOrder}
          />
        </div>
      )}
    </Dialog>
  );
}
