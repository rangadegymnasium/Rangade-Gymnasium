import { CalendarDays, ClipboardCheck, Clock, HelpCircle, Home, ListChecks, MessageCircle, User, Users } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { canSendWhatsapp } from '@/lib/whatsapp';
import { MobileShell, type AccountLink, type MobileTab } from '@/layouts/MobileShell';

// TSD 13.5 / DSD 3.1: Home | Members | Attendance | Tasks | Profile
const tabs: MobileTab[] = [
  { to: '/staff', label: 'Home', labelKey: 'shell.staff.tabs.home', icon: Home, end: true },
  { to: '/staff/members', label: 'Members', labelKey: 'shell.staff.tabs.members', icon: Users },
  { to: '/staff/attendance', label: 'Attendance', labelKey: 'shell.staff.tabs.attendance', icon: Clock },
  { to: '/staff/tasks', label: 'Tasks', labelKey: 'shell.staff.tabs.tasks', icon: ListChecks },
  { to: '/staff/profile', label: 'Profile', labelKey: 'shell.staff.tabs.profile', icon: User },
];

const accountLinks: AccountLink[] = [
  { to: '/staff/profile', label: 'My profile', labelKey: 'shell.staff.links.profile', icon: User },
  { to: '/staff/attendance', label: 'My attendance', labelKey: 'shell.staff.links.attendance', icon: ClipboardCheck },
  { to: '/staff/whatsapp', label: 'WhatsApp queue', labelKey: 'shell.staff.links.whatsapp', icon: MessageCircle },
  { to: '/staff/timetable', label: 'Exercise timetable', labelKey: 'staff.nav.timetable', icon: CalendarDays },
  { to: '/staff/profile#help', label: 'Help', labelKey: 'shell.staff.links.help', icon: HelpCircle },
];

export default function StaffLayout() {
  const { user } = useAuth();
  // The WhatsApp queue needs the owner-granted permission; don't offer a link that only leads to "no access".
  const links = canSendWhatsapp(user) ? accountLinks : accountLinks.filter((link) => link.to !== '/staff/whatsapp');
  return <MobileShell tabs={tabs} roleLabel="Staff" homePath="/staff" accountLinks={links} />;
}
