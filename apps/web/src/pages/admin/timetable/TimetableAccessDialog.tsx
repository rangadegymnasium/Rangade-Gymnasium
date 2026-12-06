import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { canManageTimetable } from '@/lib/timetable';
import { ConfirmDialog, RadioGroup, notify } from '@/components/ui';
import type { StaffProfile } from '@/types/domain';
import { useT } from '@/lib/i18n';

/** Effective timetable access for a staff row: explicit manage_timetable, else trainers by designation. */
export function hasTimetableAccess(staff: StaffProfile): boolean {
  return canManageTimetable(staff.role ?? 'staff', staff.permissions, staff.designation);
}

/** Allows or blocks a staff login from changing the exercise timetable (manage_timetable). Audited with a reason. */
export function TimetableAccessDialog({ staff, onClose }: { staff: StaffProfile; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const current = hasTimetableAccess(staff);
  const [grant, setGrant] = useState<'grant' | 'revoke'>(current ? 'revoke' : 'grant');
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminOps.timetable.access.title')}
      description={t('adminOps.timetable.access.description')}
      confirmLabel={grant === 'grant' ? t('adminOps.timetable.access.allow') : t('adminOps.removeAccess')}
      requireReason
      reasonLabel={t('adminOps.whyChange')}
      onConfirm={async (reason) => {
        try {
          await api.staff.updatePermissions(staff.user_id, { manage_timetable: grant === 'grant' }, reason);
          notify.success(grant === 'grant' ? t('adminOps.timetable.access.granted') : t('adminOps.timetable.access.removed'), staff.full_name);
          for (const key of ['staff', 'timetable']) void qc.invalidateQueries({ queryKey: [key] });
        } catch (error) {
          notify.error(t('adminOps.permissionUpdateFailed'), userMessageForError(error));
          throw error;
        }
      }}
    >
      <p className="flex items-center gap-2 text-sm text-fg">
        <CalendarDays aria-hidden className="size-4 text-muted" />
        {t(current ? 'adminOps.timetable.access.currentCan' : 'adminOps.timetable.access.currentView', { name: staff.full_name, designation: staff.designation })}
      </p>
      <RadioGroup
        name="timetable-access"
        label={t('adminOps.changeTo')}
        value={grant}
        onChange={(v) => setGrant(v as 'grant' | 'revoke')}
        options={[
          { value: 'grant', label: t('adminOps.timetable.access.canEdit') },
          { value: 'revoke', label: t('adminOps.timetable.access.viewOnly') },
        ]}
      />
    </ConfirmDialog>
  );
}
