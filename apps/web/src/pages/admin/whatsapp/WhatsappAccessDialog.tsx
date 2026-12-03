import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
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
  const current = hasWhatsappAccess(staff);
  const [grant, setGrant] = useState<'grant' | 'revoke'>(current ? 'revoke' : 'grant');
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="WhatsApp queue access"
      description="People with this permission send the prepared reminders from the gym’s WhatsApp number and mark them sent. Every message they mark is recorded with their name."
      confirmLabel={grant === 'grant' ? 'Allow' : 'Remove access'}
      requireReason
      reasonLabel="Why is this change needed?"
      onConfirm={async (reason) => {
        try {
          await api.staff.updatePermissions(staff.user_id, { send_whatsapp: grant === 'grant' }, reason);
          notify.success(grant === 'grant' ? 'WhatsApp queue access granted' : 'WhatsApp queue access removed', staff.full_name);
          for (const key of ['staff', 'whatsapp-queue']) void qc.invalidateQueries({ queryKey: [key] });
        } catch (error) {
          notify.error('Couldn’t update the permission', userMessageForError(error));
          throw error;
        }
      }}
    >
      <p className="flex items-center gap-2 text-sm text-fg">
        <MessageCircle aria-hidden className="size-4 text-muted" />
        {staff.full_name}: currently {current ? 'can send' : 'cannot send'}
      </p>
      <RadioGroup
        name="whatsapp-access"
        label="Change to"
        value={grant}
        onChange={(v) => setGrant(v as 'grant' | 'revoke')}
        options={[
          { value: 'grant', label: 'Can send from the WhatsApp queue' },
          { value: 'revoke', label: 'No WhatsApp queue access' },
        ]}
      />
    </ConfirmDialog>
  );
}
