import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { HelpCircle, KeyRound, Lock, LogOut, Mail, Phone, ReceiptIndianRupee } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { formatDate } from '@/lib/dates';
import { ROLE_LABEL } from '@/lib/permissions';
import { displayLoginId } from '@/lib/login-id';
import { Avatar, Button, Card, Chip, DescriptionList, ListItem, Notice, PageHeader, SectionHeader, Skeleton, StatusChip, notify } from '@/components/ui';
import { AppUpdateRow } from '@/components/app-update-row';
import { useTodayAttendance } from './shared';

export default function StaffProfile() {
  const { user, gymName, signOut } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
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
      notify.error('Sign-out did not finish', 'Your session on this device has been cleared.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader title="Profile" />

      <section aria-label="Your account" className="flex items-center gap-4 rounded-3xl border border-line bg-surface p-5">
        <Avatar name={user?.display_name} size="xl" />
        <div className="min-w-0">
          <p className="truncate font-display text-xl font-bold">{staff?.full_name ?? user?.display_name}</p>
          <p className="truncate text-sm text-muted tabular">{user?.email ? <>Login ID: {displayLoginId(user.email)}</> : null}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Chip tone="accent">{user ? ROLE_LABEL[user.role] : 'Staff'}</Chip>
            <StatusChip status={user?.account_status} kind="account" />
          </div>
        </div>
      </section>

      <Card className="rounded-3xl">
        <SectionHeader title="Staff details" />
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
              { label: 'Staff ID', value: <span className="tabular">{staff?.staff_code ?? '—'}</span> },
              { label: 'Designation', value: staff?.designation ?? '—' },
              { label: 'Mobile', value: <span className="tabular">{staff?.phone ?? '—'}</span> },
              { label: 'Joined', value: <span className="tabular">{formatDate(staff?.joining_date)}</span> },
              { label: 'Employment', value: staff ? <StatusChip status={staff.employment_status} kind="account" /> : '—' },
              { label: 'Gym', value: gymName },
            ]}
          />
        )}
      </Card>

      <Card className="rounded-3xl" padding="sm">
        <ListItem
          to="/staff/payslips"
          leading={<ReceiptIndianRupee aria-hidden className="size-5 text-info-fg" />}
          title="My payslips"
          subtitle="Salary slips finalised by the owner"
        />
      </Card>

      <Notice tone="info" icon={<Lock className="text-info-fg" />} title="Role and permissions">
        Your role and what you can see are set by the gym owner. You can’t change them here.
      </Notice>

      <Notice tone="info" icon={<KeyRound className="text-info-fg" />} title="Password">
        Your password is set by the gym admin. Ask them if you need a new one.
      </Notice>

      <Card id="help" className="scroll-mt-20 rounded-3xl">
        <SectionHeader title={<span className="flex items-center gap-2"><HelpCircle aria-hidden className="size-5" /> Help</span>} />
        <ul className="space-y-3 text-sm text-muted">
          <li>
            <span className="font-semibold text-fg">Forgot to check out?</span> Ask the gym owner to correct it. They record a reason and the original entry is kept.
          </li>
          <li>
            <span className="font-semibold text-fg">Check-in didn’t go through?</span> The card on Home says whether it was saved. If it says “Not confirmed yet”, reconnect and tap “Check status” before trying again.
          </li>
          <li>
            <span className="font-semibold text-fg">Member asks about fees or health?</span> Staff can’t see these. Start a follow-up or refer them to the gym owner.
          </li>
          <li>
            <span className="font-semibold text-fg">Wrong details or can’t sign in?</span> Contact the gym owner or admin.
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

      <AppUpdateRow />

      <Button variant="secondary" size="lg" fullWidth loading={busy} loadingText="Signing out…" leftIcon={<LogOut aria-hidden className="size-5" />} onClick={handleSignOut}>
        Sign out
      </Button>
      <p className="text-center text-xs text-muted">Signing out clears member information cached on this device.</p>
    </div>
  );
}
