import { Activity, Bell, CalendarDays, CreditCard, HeartPulse, Home, LifeBuoy, Receipt, Scale, Target, User } from 'lucide-react';
import { useUnreadNotifications } from '@/pages/member/shared';
import { MobileShell, type AccountLink, type MobileTab } from '@/layouts/MobileShell';

// Member app (owner's reference design): Home | Timetable | Activity | Goals | Profile in a floating pill bar.
// Membership, Payments, Notifications, BMI and Support stay one tap away on Home and in the account menu.
const tabs: MobileTab[] = [
  { to: '/member', label: 'Home', labelKey: 'shell.member.tabs.home', icon: Home, end: true },
  { to: '/member/timetable', label: 'Timetable', labelKey: 'member.ui.tabs.timetable', icon: CalendarDays },
  { to: '/member/activity', label: 'Activity', labelKey: 'member.ui.tabs.activity', icon: Activity },
  { to: '/member/goals', label: 'Goals', labelKey: 'member.nav.goals', icon: Target },
  { to: '/member/profile', label: 'Profile', labelKey: 'shell.member.tabs.profile', icon: User },
];

const accountLinks: AccountLink[] = [
  { to: '/member/profile', label: 'Profile & preferences', labelKey: 'shell.member.links.profile', icon: User },
  { to: '/member/membership', label: 'Membership', labelKey: 'shell.member.tabs.membership', icon: CreditCard },
  { to: '/member/payments', label: 'Payments', labelKey: 'shell.member.tabs.payments', icon: Receipt },
  { to: '/member/health', label: 'Health declaration', labelKey: 'shell.member.links.health', icon: HeartPulse },
  { to: '/member/body', label: 'BMI & body', labelKey: 'member.nav.body', icon: Scale },
  { to: '/member/timetable', label: 'Exercise timetable', labelKey: 'member.ui.links.timetable', icon: CalendarDays },
  { to: '/member/notifications', label: 'Notifications', labelKey: 'shell.member.links.notifications', icon: Bell },
  { to: '/member/support', label: 'Renewal & support', labelKey: 'shell.member.links.support', icon: LifeBuoy },
];

export default function MemberLayout() {
  const unread = useUnreadNotifications();
  return (
    <MobileShell
      variant="member"
      notificationsBadge={unread}
      tabs={tabs}
      roleLabel="Member"
      homePath="/member"
      notificationsPath="/member/notifications"
      accountLinks={accountLinks}
    />
  );
}
