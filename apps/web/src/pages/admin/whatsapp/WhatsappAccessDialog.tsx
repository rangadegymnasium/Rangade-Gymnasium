import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { useT } from '@/lib/i18n';
import { ConfirmDialog, RadioGroup, notify } from '@/components/ui';
import type { StaffProfile } from '@/types/domain';

/** Effective send_whatsapp for a staff/admin row (admins default to allowed). */
export function hasWhatsappAccess(staff: StaffProfile): boolean {
  const value = (staff.permissions as Record<string, unknown> | undefined)?.send_whatsapp;
  return staff.role === 'admin' ? value !== false : value === true;
}

/** Grants or removes the send_whatsapp permission (WhatsApp queue) for a login. Audited with a reason. */
export function WhatsappAccessDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const qc = useQueryClient();
  const t = useT();
  const current = hasWhatsappAccess(staff);
  const [grant, setGrant] = useState<'grant' | 'revoke'>(current ? 'revoke' : 'grant');
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminComms.waAccess.title')}
      description={t('adminComms.waAccess.description')}
      confirmLabel={grant === 'grant' ? t('adminComms.waAccess.allow') : t('adminComms.waAccess.remove')}
      requireReason
      reasonLabel={t('adminComms.waAccess.reason')}
      onConfirm={async (reason) => {
        try {
          await api.staff.updatePermissions(staff.user_id, { send_whatsapp: grant === 'grant' }, reason);
          notify.success(grant === 'grant' ? t('adminComms.waAccess.granted') : t('adminComms.waAccess.removed'), staff.full_name);
          for (const key of ['staff', 'whatsapp-queue']) void qc.invalidateQueries({ queryKey: [key] });
        } catch (error) {
          notify.error(t('adminComms.waAccess.failed'), userMessageForError(error));
          throw error;
        }
      }}
    >
      <p className="flex items-center gap-2 text-sm text-fg">
        <MessageCircle aria-hidden className="size-4 text-muted" />
        {current ? t('adminComms.waAccess.currentlyCan', { name: staff.full_name }) : t('adminComms.waAccess.currentlyCannot', { name: staff.full_name })}
      </p>
      <RadioGroup
        name="whatsapp-access"
        label={t('adminComms.waAccess.changeTo')}
        value={grant}
        onChange={(v) => setGrant(v as 'grant' | 'revoke')}
        options={[
          { value: 'grant', label: t('adminComms.waAccess.canSend') },
          { value: 'revoke', label: t('adminComms.waAccess.noAccess') },
        ]}
      />
    </ConfirmDialog>
  );
}
