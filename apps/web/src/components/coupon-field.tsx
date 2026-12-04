import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, TicketPercent, XCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { normaliseCouponCode } from '@/lib/coupons';
import { formatINR } from '@/lib/money';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { Button, Input } from '@/components/ui';
import type { CouponPurchaseKind, CouponQuote } from '@/types/coupons';

export interface CouponFieldProps {
  /** Plan being bought; no quote is requested until a plan is chosen. */
  planId: string | null | undefined;
  /** Member the purchase is for. Members may omit it (the server uses their own record). */
  memberId?: string | null;
  kind: CouponPurchaseKind;
  /**
   * Called with the latest server quote (valid or not), or null while the field is empty,
   * the code is being typed, or a quote is loading. Apply a coupon only when `quote?.valid`
   * and send `quote.code` as `coupon_code`; the server re-validates on redemption.
   */
  onQuote: (quote: CouponQuote | null) => void;
  /** Called with the normalised code as typed (empty when cleared), so a form can wait for its quote. */
  onCodeChange?: (code: string) => void;
  /** Initial code (e.g. restored from a draft). */
  defaultCode?: string;
  disabled?: boolean;
  label?: string;
  className?: string;
}

/** Debounced coupon input that shows the server quote (discount and new total) or why it does not apply. */
export function CouponField({ planId, memberId, kind, onQuote, onCodeChange, defaultCode = '', disabled, label = 'Coupon code', className }: CouponFieldProps) {
  const [code, setCode] = useState(defaultCode);
  const normalised = normaliseCouponCode(code);
  const debounced = useDebouncedValue(normalised, 400);
  const settled = debounced === normalised;
  const enabled = Boolean(planId) && debounced.length >= 3 && !disabled;

  const quote = useQuery({
    queryKey: ['coupons', 'quote', debounced, planId, memberId ?? null, kind],
    queryFn: () => api.coupons.quote({ code: debounced, plan_id: planId as string, member_id: memberId ?? null, kind }),
    enabled,
    staleTime: 15_000,
    retry: false,
    meta: { silentError: true },
  });

  const onQuoteRef = useRef(onQuote);
  onQuoteRef.current = onQuote;
  const onCodeChangeRef = useRef(onCodeChange);
  onCodeChangeRef.current = onCodeChange;
  useEffect(() => {
    onCodeChangeRef.current?.(normalised);
  }, [normalised]);
  const current = enabled && settled && !quote.isFetching ? quote.data ?? null : null;
  useEffect(() => {
    onQuoteRef.current(current);
  }, [current]);

  const describedBy = 'coupon-field-status';
  let status: ReactNode = null;
  if (!normalised) {
    status = null;
  } else if (!planId) {
    status = <span className="text-muted">Choose a plan to check this coupon.</span>;
  } else if (normalised.length < 3) {
    status = <span className="text-muted">Coupon codes have at least 3 characters.</span>;
  } else if (!settled || quote.isFetching) {
    status = <span className="text-muted">Checking coupon…</span>;
  } else if (quote.isError) {
    status = (
      <span className="text-danger-fg">
        {userMessageForError(quote.error)}{' '}
        <Button variant="link" size="sm" onClick={() => quote.refetch()}>Retry</Button>
      </span>
    );
  } else if (quote.data?.valid) {
    status = (
      <span className="flex items-start gap-1.5 text-positive-fg">
        <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          <span className="font-medium">{quote.data.code}</span> applied: <span className="tabular">−{formatINR(quote.data.discount_minor)}</span>.
          {' '}New amount <span className="tabular font-semibold">{formatINR(quote.data.total_minor ?? quote.data.amount_minor)}</span>
          {quote.data.tax_minor ? ' incl. tax' : ''}
          <span className="text-muted"> (was {formatINR(quote.data.base_minor)})</span>
        </span>
      </span>
    );
  } else if (quote.data) {
    status = (
      <span className="flex items-start gap-1.5 text-danger-fg">
        <XCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{quote.data.reason ?? 'This coupon cannot be applied.'}</span>
      </span>
    );
  }

  return (
    <div className={className}>
      <div className="flex items-end gap-2">
        <Input
          label={label}
          optional
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          placeholder="e.g. WELCOME10"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={32}
          disabled={disabled}
          leftAdornment={<TicketPercent aria-hidden className="size-4" />}
          aria-describedby={describedBy}
          containerClassName="flex-1"
        />
        {code && (
          <Button variant="ghost" onClick={() => setCode('')} disabled={disabled} aria-label="Remove coupon">
            Clear
          </Button>
        )}
      </div>
      <p id={describedBy} role="status" aria-live="polite" className="mt-1.5 min-h-5 text-sm">
        {status}
      </p>
    </div>
  );
}
