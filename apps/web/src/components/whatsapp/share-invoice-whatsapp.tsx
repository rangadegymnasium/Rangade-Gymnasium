import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy, ExternalLink, MessageCircle } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { buildWhatsappLink, canSendWhatsapp, handleWhatsappLinkClick } from '@/lib/whatsapp';
import { Button, Dialog, IconButton, Notice, buttonStyles, cn, toast } from '@/components/ui';
import type { WhatsappInvoiceMessage } from '@/types/whatsapp';
import { T, useT } from '@/lib/i18n';

interface ShareInvoiceWhatsappProps {
  invoiceId: string;
  invoiceNo: string;
  /** Cancelled/draft invoices cannot be shared: the button is hidden. */
  status?: string;
  /** Icon-only button for dense tables. */
  compact?: boolean;
  variant?: 'secondary' | 'ghost' | 'outline';
  className?: string;
}

/**
 * "Share on WhatsApp": asks the server for a polite message with a fresh secure invoice link
 * (/i/<token>), shows a preview, then opens the gym's own WhatsApp via wa.me. Nothing is sent
 * automatically — the person presses Send in WhatsApp.
 */
export function ShareInvoiceWhatsappButton({ invoiceId, invoiceNo, status, compact, variant = 'secondary', className }: ShareInvoiceWhatsappProps) {
  const t = useT();
  const { user } = useAuth();
  const [message, setMessage] = useState<WhatsappInvoiceMessage | null>(null);
  const prepare = useMutation({
    meta: { silentError: true },
    mutationFn: () => api.whatsapp.messageForInvoice(invoiceId),
    onSuccess: setMessage,
    onError: (e) => toast.error(t('shared.whatsapp.prepareFailed'), { description: userMessageForError(e) }),
  });

  if (!canSendWhatsapp(user) || user?.role !== 'admin' || status === 'cancelled' || status === 'draft') return null;

  const label = t('shared.whatsapp.shareInvoice', { no: invoiceNo });
  return (
    <span onClick={(e) => e.stopPropagation()} className={cn('inline-flex', className)}>
      {compact ? (
        <IconButton size="sm" label={label} icon={<MessageCircle aria-hidden className="size-4" />} loading={prepare.isPending} onClick={() => prepare.mutate()} />
      ) : (
        <Button size="sm" variant={variant} aria-label={label} loading={prepare.isPending} leftIcon={<MessageCircle aria-hidden className="size-4" />} onClick={() => prepare.mutate()}>
          {t('shared.whatsapp.share')}
        </Button>
      )}
      {message && <WhatsappMessageDialog title={t('shared.whatsapp.shareInvoiceTitle', { no: invoiceNo })} message={message} onClose={() => setMessage(null)} />}
    </span>
  );
}

export function WhatsappMessageDialog({ title, message, onClose }: { title: string; message: WhatsappInvoiceMessage; onClose: () => void }) {
  const t = useT();
  const link = buildWhatsappLink(message.to_e164, message.text);
  const copy = async (value: string, what: 'message' | 'link') => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(what === 'message' ? t('shared.whatsapp.messageCopied') : t('shared.whatsapp.linkCopied'));
    } catch {
      toast.error(what === 'message' ? t('shared.whatsapp.copyMessageFailed') : t('shared.whatsapp.copyLinkFailed'), { description: t('shared.whatsapp.copyManually') });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={title}
      description={message.own_number ? t('shared.whatsapp.toFrom', { phone: message.to_e164, own: message.own_number }) : t('shared.whatsapp.to', { phone: message.to_e164 })}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('shared.whatsapp.close')}</Button>
          {link ? (
            <a href={link.url} target="_blank" rel="noopener noreferrer" className={buttonStyles({ variant: 'primary' })} onClick={(e) => { handleWhatsappLinkClick(e, link.url); window.setTimeout(onClose, 300); }}>
              <ExternalLink aria-hidden className="size-4" /> {t('shared.whatsapp.open')}
            </a>
          ) : null}
        </>
      )}
    >
      <div className="space-y-3 pb-2">
        {message.whatsapp_opted_out && (
          <Notice tone="warn" title={t('shared.whatsapp.optedOutTitle')}>{t('shared.whatsapp.optedOut')}</Notice>
        )}
        {!link && <Notice tone="danger">{t('shared.whatsapp.badNumber')}</Notice>}
        {link?.truncated && <Notice tone="info">{t('shared.whatsapp.truncated')}</Notice>}
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-surface-sunken p-3 font-sans text-sm text-fg">{message.text}</pre>
        <p className="text-xs text-muted">
          <T k="shared.whatsapp.linkValid" values={{ date: <span className="tabular">{formatDate(message.expires_at)}</span> }} />
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copy(message.text, 'message')}>{t('shared.whatsapp.copyMessage')}</Button>
          <Button size="sm" variant="ghost" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copy(message.url, 'link')}>{t('shared.whatsapp.copyLink')}</Button>
        </div>
      </div>
    </Dialog>
  );
}
