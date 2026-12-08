import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Camera, HelpCircle, KeyRound, Lock, LogOut, Mail, Phone, ReceiptIndianRupee } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { formatDate } from '@/lib/dates';
import { displayLoginId } from '@/lib/login-id';
import { Avatar, Button, Card, Chip, DescriptionList, ListItem, Notice, PageHeader, SectionHeader, Skeleton, StatusChip, notify } from '@/components/ui';
import { AppUpdateRow } from '@/components/app-update-row';
import { LanguageSection } from '@/components/language-picker';
import { MyPhotoDialog } from '@/components/photo-dialogs';
import { useT } from '@/lib/i18n';
import { useTodayAttendance } from './shared';

export default function StaffProfile() {
  const t = useT();
  const { user, gymName, avatarUrl, signOut } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const today = useTodayAttendance();
  const session = useQuery({ queryKey: ['staff', 'session'], queryFn: () => api.bootstrap(), staleTime: 5 * 60_000 });
  const staff = today.data?.staff ?? session.data?.staff ?? null;
  const settings = session.data?.gym?.settings;
  const loadingProfile = today.isPending && session.isPending;
  // "Help" in the account menu links to /staff/profile#help; the SPA router does not scroll to hashes itself.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash]);

  const handleSignOut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } catch {
      notify.error(t('staff.profile.signOutFailed'), t('staff.profile.signOutFailedBody'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader title={t('staff.profile.title')} />

      <section aria-label={t('staff.profile.account')} className="flex items-center gap-4 rounded-3xl border border-line bg-surface p-5">
        <Avatar name={user?.display_name} src={avatarUrl} size="xl" />
        <div className="min-w-0">
          <p className="truncate font-display text-xl font-bold">{staff?.full_name ?? user?.display_name}</p>
          <p className="truncate text-sm text-muted tabular">{user?.email ? t('staff.profile.loginId', { id: displayLoginId(user.email) }) : null}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Chip tone="accent">{t(`shell.roles.${user?.role ?? 'staff'}`)}</Chip>
            <StatusChip status={user?.account_status} kind="account" />
          </div>
          <Button size="sm" variant="ghost" className="-ml-3 mt-1 rounded-full text-fg" leftIcon={<Camera aria-hidden className="size-4" />} onClick={() => setPhotoOpen(true)}>
            {avatarUrl ? t('photo.changePhoto') : t('photo.addPhoto')}
          </Button>
        </div>
      </section>
      <MyPhotoDialog open={photoOpen} onOpenChange={setPhotoOpen} />

      <Card className="rounded-3xl">
        <SectionHeader title={t('staff.profile.details')} />
        {loadingProfile ? (
          <div className="space-y-3">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        ) : (
          <DescriptionList
            columns={2}
            items={[
              { label: t('staff.profile.staffId'), value: <span className="tabular">{staff?.staff_code ?? '—'}</span> },
              { label: t('staff.profile.designation'), value: staff?.designation ?? '—' },
              { label: t('staff.profile.mobile'), value: <span className="tabular">{staff?.phone ?? '—'}</span> },
              { label: t('staff.profile.joined'), value: <span className="tabular">{formatDate(staff?.joining_date)}</span> },
              { label: t('staff.profile.employment'), value: staff ? <StatusChip status={staff.employment_status} kind="account" /> : '—' },
              { label: t('staff.profile.gym'), value: gymName },
            ]}
          />
        )}
      </Card>

      <Card className="rounded-3xl" padding="sm">
        <ListItem
          to="/staff/payslips"
          leading={<ReceiptIndianRupee aria-hidden className="size-5 text-info-fg" />}
          title={t('staff.profile.payslips')}
          subtitle={t('staff.profile.payslipsSub')}
        />
      </Card>

      <Notice tone="info" icon={<Lock className="text-info-fg" />} title={t('staff.profile.roleTitle')}>
        {t('staff.profile.roleBody')}
      </Notice>

      <Notice tone="info" icon={<KeyRound className="text-info-fg" />} title={t('staff.profile.passwordTitle')}>
        {t('staff.profile.passwordBody')}
      </Notice>

      <Card id="help" className="scroll-mt-20 rounded-3xl">
        <SectionHeader title={<span className="flex items-center gap-2"><HelpCircle aria-hidden className="size-5" /> {t('staff.profile.help')}</span>} />
        <ul className="space-y-3 text-sm text-muted">
          <li>
            <span className="font-semibold text-fg">{t('staff.profile.helpCheckoutQ')}</span> {t('staff.profile.helpCheckoutA')}
          </li>
          <li>
            <span className="font-semibold text-fg">{t('staff.profile.helpCheckinQ')}</span> {t('staff.profile.helpCheckinA')}
          </li>
          <li>
            <span className="font-semibold text-fg">{t('staff.profile.helpFeesQ')}</span> {t('staff.profile.helpFeesA')}
          </li>
          <li>
            <span className="font-semibold text-fg">{t('staff.profile.helpSignInQ')}</span> {t('staff.profile.helpSignInA')}
          </li>
        </ul>
        {(settings?.support_phone || settings?.support_email) && (
          <div className="mt-4 flex flex-wrap gap-2">
            {settings.support_phone && (
              <a href={`tel:${settings.support_phone}`} className="focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold tabular">
                <Phone aria-hidden className="size-4" /> {settings.support_phone}
              </a>
            )}
            {settings.support_email && (
              <a href={`mailto:${settings.support_email}`} className="focus-ring inline-flex min-h-11 max-w-full items-center gap-2 break-all rounded-xl border border-line px-3 text-sm font-semibold">
                <Mail aria-hidden className="size-4" /> {settings.support_email}
              </a>
            )}
          </div>
        )}
      </Card>

      <LanguageSection />

      <AppUpdateRow />

      <Button variant="secondary" size="lg" fullWidth loading={busy} loadingText={t('staff.profile.signingOut')} leftIcon={<LogOut aria-hidden className="size-5" />} onClick={handleSignOut}>
        {t('staff.profile.signOut')}
      </Button>
      <p className="text-center text-xs text-muted">{t('staff.profile.signOutNote')}</p>
    </div>
  );
}
