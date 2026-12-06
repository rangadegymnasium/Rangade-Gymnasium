import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download, Share2 } from 'lucide-react';
import { Button, Skeleton, cn, toast } from '@/components/ui';
import { upiQrFileName } from '@/lib/upi';
import { translate, useT } from '@/lib/i18n';

export interface UpiQrProps {
  /** The upi://pay link to encode. */
  uri: string;
  /** Rendered size in CSS pixels. */
  size?: number;
  /** Accessible description, e.g. "UPI QR code to pay ₹1,770 to Rangade Gymnasium". */
  label: string;
  /** Used for the downloaded/shared PNG file name. */
  orderRef?: string;
  /** Show Download / Share buttons. */
  actions?: boolean;
  className?: string;
}

/**
 * Dynamic UPI QR. Shown as SVG (sharp at any size, no canvas needed); a PNG is
 * generated only when the user downloads or shares it.
 */
export function UpiQr({ uri, size = 240, label, orderRef = 'payment', actions = true, className }: UpiQrProps) {
  const t = useT();
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<'download' | 'share' | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSvg(null);
    setFailed(false);
    QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } })
      .then((markup) => { if (!cancelled) setSvg(markup); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [uri]);

  const pngBlob = async (): Promise<Blob> => {
    const dataUrl = await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 2, width: 720 });
    return (await fetch(dataUrl)).blob();
  };

  const download = async () => {
    setBusy('download');
    try {
      const blob = await pngBlob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = upiQrFileName(orderRef);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error(translate('shared.upi.qr.imageFailed'), { description: translate('shared.upi.qr.imageFailedBody') });
    } finally {
      setBusy(null);
    }
  };

  const canShareFiles = typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  const share = async () => {
    setBusy('share');
    try {
      const file = new File([await pngBlob()], upiQrFileName(orderRef), { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: translate('shared.upi.qr.shareTitle'), text: label });
      } else {
        await download();
      }
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== 'AbortError') {
        toast.error(translate('shared.upi.qr.shareFailed'), { description: translate('shared.upi.qr.shareFailedBody') });
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={cn('flex flex-col items-center gap-3', className)}>
      {/* Scales down to the available width (320px phones, dialogs) and stays square; never wider than `size`. */}
      <div className="aspect-square w-full rounded-2xl bg-white p-3 shadow-card" style={{ maxWidth: size + 24 }}>
        {svg ? (
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
            width={size}
            height={size}
            alt={label}
            className="block size-full select-none"
            draggable={false}
          />
        ) : failed ? (
          <div role="alert" className="flex h-full items-center justify-center p-4 text-center text-sm text-black">
            {t('shared.upi.qr.drawFailed')}
          </div>
        ) : (
          <div role="status" className="size-full">
            <span className="sr-only">{t('shared.upi.qr.drawing')}</span>
            <Skeleton className="size-full" />
          </div>
        )}
      </div>
      {actions && svg && (
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} loading={busy === 'download'} onClick={() => void download()}>
            {t('shared.upi.qr.download')}
          </Button>
          {canShareFiles && (
            <Button size="sm" variant="secondary" leftIcon={<Share2 aria-hidden className="size-4" />} loading={busy === 'share'} onClick={() => void share()}>
              {t('shared.upi.qr.share')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
