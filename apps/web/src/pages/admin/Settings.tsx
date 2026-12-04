import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { can } from '@/lib/permissions';
import { useAuth } from '@/app/auth-context';
import { LoadingState, PageHeader, PermissionDenied, QueryState, Select, Tabs } from '@/components/ui';
import { IntegrationStatusCard } from './comms/integration-status';
import { gymQueryKey } from './settings/gym-settings';
import {
  AttendanceSection,
  BackupSection,
  GymProfileSection,
  InvoiceSection,
  OperationsSection,
  PrivacySection,
  RolesSection,
} from './settings/sections';
import { UpiSettingsSection } from './upi/UpiSettingsSection';
import { WhatsappSettingsSection } from './whatsapp/WhatsappSettingsSection';
import { WebsiteAppsSection } from './settings/website-section';

const SECTIONS = [
  { value: 'profile', label: 'Gym profile' },
  { value: 'invoices', label: 'Invoices & GST' },
  { value: 'attendance', label: 'Attendance' },
  { value: 'reminders', label: 'Reminders & sessions' },
  { value: 'privacy', label: 'Privacy' },
  { value: 'upi', label: 'UPI payments' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'website', label: 'Website & apps' },
  { value: 'access', label: 'Roles & system' },
] as const;
type Section = (typeof SECTIONS)[number]['value'];

/** Settings (DSD 7.2 "Settings & audit"). Each section saves independently and every save is audited server-side. */
export default function AdminSettings() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const param = params.get('section');
  const section: Section = SECTIONS.some((s) => s.value === param) ? (param as Section) : 'profile';
  const canManage = can(user?.role, 'settings:manage') && user?.permissions.manage_settings !== false;
  const gym = useQuery({ queryKey: gymQueryKey, queryFn: () => api.settings.gym(), enabled: canManage });

  const goTo = (v: string) => setParams(v === 'profile' ? {} : { section: v }, { replace: true });

  if (!canManage) return <PermissionDenied description="Only the gym owner or an admin can change settings." backTo="/admin" />;

  return (
    <div>
      <PageHeader title="Settings" description="Gym details, invoices, attendance, privacy and integrations" />
      {/* Nine sections don't fit a phone's tab strip (the current one scrolled out of view), so phones get a picker. */}
      <Select label="Settings section" value={section} onChange={(e) => goTo(e.target.value)} containerClassName="mb-4 md:hidden"
        options={SECTIONS.map((s) => ({ value: s.value, label: s.label }))} />
      <Tabs label="Settings sections" value={section} onValueChange={goTo}
        items={SECTIONS.map((s) => ({ value: s.value, label: s.label }))} className="mb-4 hidden md:block" />
      {section === 'attendance' ? (
        <div className="max-w-4xl"><AttendanceSection /></div>
      ) : section === 'website' ? (
        <div className="max-w-4xl"><WebsiteAppsSection /></div>
      ) : section === 'access' ? (
        <>
          <RolesSection />
          <BackupSection />
          <IntegrationStatusCard />
        </>
      ) : (
        <QueryState query={gym} loading={<LoadingState variant="detail" label="Loading settings" />}>
          {(g) => (
            <div className="max-w-4xl">
              {section === 'profile' && <GymProfileSection gym={g} />}
              {section === 'invoices' && <InvoiceSection gym={g} />}
              {section === 'reminders' && <OperationsSection gym={g} />}
              {section === 'privacy' && <PrivacySection gym={g} />}
              {section === 'upi' && <UpiSettingsSection gym={g} />}
              {section === 'whatsapp' && <WhatsappSettingsSection gym={g} />}
            </div>
          )}
        </QueryState>
      )}
    </div>
  );
}
