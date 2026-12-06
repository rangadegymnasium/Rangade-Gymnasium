import { ListItem } from '@/components/ui';
import { QrCode } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { useUpiConfig } from './use-upi-config';

/** Staff Home entry to desk UPI orders (hidden until the owner enables UPI). */
export function StaffUpiLink() {
  const t = useT();
  const config = useUpiConfig();
  if (!config.data?.enabled) return null;
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <ListItem to="/staff/upi" leading={<QrCode aria-hidden className="size-5 text-muted" />} title={t('shared.upi.desk.staffLinkTitle')} subtitle={t('shared.upi.desk.staffLinkSubtitle')} />
    </div>
  );
}
