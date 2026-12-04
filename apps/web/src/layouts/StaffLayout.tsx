import { ClipboardCheck, Clock, HelpCircle, Home, ListChecks, MessageCircle, User, Users } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { canSendWhatsapp } from '@/lib/whatsapp';
import { MobileShell, type AccountLink, type MobileTab } from '@/layouts/MobileShell';

// TSD 13.5 / DSD 3.1: Home | Members | Attendance | Tasks | Profile
const tabs: MobileTab[] = [
  { to: '/staff', label: 'Home', icon: Home, end: true },
  { to: '/staff/members', label: 'Members', icon: Users },
  { to: '/staff/attendance', label: 'Attendance', icon: Clock },
  { to: '/staff/tasks', label: 'Tasks', icon: ListChecks },
  { to: '/staff/profile', label: 'Profile', icon: User },
];

const accountLinks: AccountLink[] = [
  { to: '/staff/profile', label: 'My profile', icon: User },
  { to: '/staff/attendance', label: 'My attendance', icon: ClipboardCheck },
  { to: '/staff/whatsapp', label: 'WhatsApp queue', icon: MessageCircle },
  { to: '/staff/profile#help', label: 'Help', icon: HelpCircle },
];

export default function StaffLayout() {
  const { user } = useAuth();
  // The WhatsApp queue needs the owner-granted permission; don't offer a link that only leads to "no access".
  const links = canSendWhatsapp(user) ? accountLinks : accountLinks.filter((link) => link.to !== '/staff/whatsapp');
  return <MobileShell tabs={tabs} roleLabel="Staff" homePath="/staff" accountLinks={links} />;
}
