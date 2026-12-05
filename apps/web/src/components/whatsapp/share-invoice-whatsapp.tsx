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
  const { user } = useAuth();
  const [message, setMessage] = useState<WhatsappInvoiceMessage | null>(null);
  const prepare = useMutation({
    meta: { silentError: true },
    mutationFn: () => api.whatsapp.messageForInvoice(invoiceId),
    onSuccess: setMessage,
    onError: (e) => toast.error('Couldn’t prepare the WhatsApp message', { description: userMessageForError(e) }),
  });

  if (!canSendWhatsapp(user) || user?.role !== 'admin' || status === 'cancelled' || status === 'draft') return null;

  const label = `Share invoice ${invoiceNo} on WhatsApp`;
  return (
    <span onClick={(e) => e.stopPropagation()} className={cn('inline-flex', className)}>
      {compact ? (
        <IconButton size="sm" label={label} icon={<MessageCircle aria-hidden className="size-4" />} loading={prepare.isPending} onClick={() => prepare.mutate()} />
      ) : (
        <Button size="sm" variant={variant} aria-label={label} loading={prepare.isPending} leftIcon={<MessageCircle aria-hidden className="size-4" />} onClick={() => prepare.mutate()}>
          Share on WhatsApp
        </Button>
      )}
      {message && <WhatsappMessageDialog title={`Share invoice ${invoiceNo}`} message={message} onClose={() => setMessage(null)} />}
    </span>
  );
}

export function WhatsappMessageDialog({ title, message, onClose }: { title: string; message: WhatsappInvoiceMessage; onClose: () => void }) {
  const link = buildWhatsappLink(message.to_e164, message.text);
  const copy = async (value: string, what: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${what} copied`);
    } catch {
      toast.error(`Couldn’t copy the ${what.toLowerCase()}`, { description: 'Select the text and copy it manually.' });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={title}
      description={`To ${message.to_e164}${message.own_number ? ` · send from ${message.own_number}` : ''}`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {link ? (
            <a href={link.url} target="_blank" rel="noopener noreferrer" className={buttonStyles({ variant: 'primary' })} onClick={(e) => { handleWhatsappLinkClick(e, link.url); window.setTimeout(onClose, 300); }}>
              <ExternalLink aria-hidden className="size-4" /> Open WhatsApp
            </a>
          ) : null}
        </>
      )}
    >
      <div className="space-y-3 pb-2">
        {message.whatsapp_opted_out && (
          <Notice tone="warn" title="This member turned off WhatsApp messages">Share only if the member asked you to send the invoice on WhatsApp.</Notice>
        )}
        {!link && <Notice tone="danger">The member’s mobile number can’t be used for WhatsApp. Copy the link and share it another way.</Notice>}
        {link?.truncated && <Notice tone="info">The message was shortened to fit WhatsApp.</Notice>}
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-surface-sunken p-3 font-sans text-sm text-fg">{message.text}</pre>
        <p className="text-xs text-muted">
          The secure link works until <span className="tabular">{formatDate(message.expires_at)}</span> and can be revoked. It shows only the invoice, the member’s name and member ID.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copy(message.text, 'Message')}>Copy message</Button>
          <Button size="sm" variant="ghost" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copy(message.url, 'Link')}>Copy link</Button>
        </div>
      </div>
    </Dialog>
  );
}
