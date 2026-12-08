import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { useT } from '@/lib/i18n';
import type { Gym } from '@/types/domain';
import { PhotoPicker } from './photo-picker';

interface DialogState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Signed-in user's own photo (members, staff and admins). Refreshes the session so shells show it at once. */
export function MyPhotoDialog({ open, onOpenChange }: DialogState) {
  const t = useT();
  const qc = useQueryClient();
  const { user, avatarUrl, refresh } = useAuth();
  const after = async () => {
    await refresh();
    void qc.invalidateQueries({ queryKey: ['portal-summary'] });
    void qc.invalidateQueries({ queryKey: ['portal-session'] });
    void qc.invalidateQueries({ queryKey: ['staff', 'session'] });
    if (user?.member_id) void qc.invalidateQueries({ queryKey: ['member', user.member_id] });
  };
  return (
    <PhotoPicker
      open={open}
      onOpenChange={onOpenChange}
      kind="photo"
      title={t('photo.myTitle')}
      description={t('photo.myDescription')}
      name={user?.display_name}
      current={avatarUrl}
      onSave={async (image) => { await api.photos.setMyPhoto(image); await after(); }}
      onRemove={async () => { await api.photos.setMyPhoto(null); await after(); }}
    />
  );
}

/** Admin: a member's photo (member detail header). */
export function MemberPhotoDialog({ open, onOpenChange, memberId, name, current }: DialogState & { memberId: string; name: string; current: string | null }) {
  const t = useT();
  const qc = useQueryClient();
  const after = () => {
    void qc.invalidateQueries({ queryKey: ['member', memberId] });
    void qc.invalidateQueries({ queryKey: ['members'] });
  };
  return (
    <PhotoPicker
      open={open}
      onOpenChange={onOpenChange}
      kind="photo"
      title={t('photo.memberTitle', { name })}
      description={t('photo.memberDescription')}
      name={name}
      current={current}
      onSave={async (image) => { await api.photos.setMemberPhoto(memberId, image); after(); }}
      onRemove={async () => { await api.photos.setMemberPhoto(memberId, null); after(); }}
    />
  );
}

/** Admin: the gym logo (Settings → Gym profile). Updates the cached gym and the signed-in shells. */
export function GymLogoDialog({ open, onOpenChange, gym, queryKey }: DialogState & { gym: Gym; queryKey: readonly unknown[] }) {
  const t = useT();
  const qc = useQueryClient();
  const { refresh } = useAuth();
  const after = async (logoUrl: string | null) => {
    qc.setQueryData<Gym>(queryKey, (old) => (old ? { ...old, logo_url: logoUrl } : old));
    void qc.invalidateQueries({ queryKey });
    await refresh();
  };
  return (
    <PhotoPicker
      open={open}
      onOpenChange={onOpenChange}
      kind="logo"
      title={t('photo.logoTitle')}
      description={t('photo.logoDescription')}
      name={gym.display_name}
      current={gym.logo_url}
      onSave={async (image) => { const { logo_url } = await api.photos.setGymLogo(image); await after(logo_url); }}
      onRemove={async () => { await api.photos.setGymLogo(null); await after(null); }}
    />
  );
}
