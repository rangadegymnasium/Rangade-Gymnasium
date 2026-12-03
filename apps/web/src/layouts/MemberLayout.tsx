import { Bell, CreditCard, HeartPulse, Home, LifeBuoy, Receipt, User } from 'lucide-react';
import { useUnreadNotifications } from '@/pages/member/shared';
import { MobileShell, type AccountLink, type MobileTab } from '@/layouts/MobileShell';

// TSD 13.5 / DSD 3.1: Home | Membership | Payments | Profile
const tabs: MobileTab[] = [
  { to: '/member', label: 'Home', icon: Home, end: true },
  { to: '/member/membership', label: 'Membership', icon: CreditCard },
  { to: '/member/payments', label: 'Payments', icon: Receipt },
  { to: '/member/profile', label: 'Profile', icon: User },
];

const accountLinks: AccountLink[] = [
  { to: '/member/profile', label: 'Profile & preferences', icon: User },
  { to: '/member/health', label: 'Health declaration', icon: HeartPulse },
  { to: '/member/notifications', label: 'Notifications', icon: Bell },
  { to: '/member/support', label: 'Renewal & support', icon: LifeBuoy },
];

export default function MemberLayout() {
  const unread = useUnreadNotifications();
  return <MobileShell notificationsBadge={unread} tabs={tabs} roleLabel="Member" homePath="/member" notificationsPath="/member/notifications" accountLinks={accountLinks} />;
}
