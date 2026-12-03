import '@testing-library/jest-dom/vitest';
import type React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import { demoApi } from '@/lib/demo';

vi.mock('@/lib/api/client', async () => {
  const demo = await import('@/lib/demo');
  return { api: demo.demoApi, APP_MODE: 'demo' };
});
import MemberHome from './Home';
import MemberMembership from './Membership';
import MemberPayments from './Payments';
import MemberProfile from './Profile';
import MemberHealth from './Health';
import MemberNotifications from './Notifications';
import MemberSupport from './Support';
import MemberInvoiceViewer from './InvoiceViewer';

function renderAt(path: string, routePath: string, element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path={routePath} element={element} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('member pages (demo adapter)', () => {
  beforeAll(async () => {
    await demoApi.auth.signIn('member@rangadegym.in', 'Member@123');
  });

  it('home shows membership card, quick actions and no health details', async () => {
    renderAt('/member', '/member', <MemberHome />);
    expect(await screen.findByLabelText('Membership', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText('Update declaration')).toBeInTheDocument();
    expect(screen.getByText('Contact gym')).toBeInTheDocument();
    expect(screen.queryByText(/injur|allerg/i)).not.toBeInTheDocument();
  });

  it.each([
    ['/member/membership', '/member/membership', <MemberMembership key="m" />, /Renewal history/],
    ['/member/payments', '/member/payments', <MemberPayments key="p" />, /Total paid/],
    ['/member/profile', '/member/profile', <MemberProfile key="pr" />, /Contact details/],
    ['/member/health', '/member/health', <MemberHealth key="h" />, /Version history/],
    ['/member/notifications', '/member/notifications', <MemberNotifications key="n" />, /Reminders, receipts/],
    ['/member/support', '/member/support', <MemberSupport key="s" />, /Send a request/],
  ])('%s renders', async (path, route, element, text) => {
    renderAt(path, route, element);
    expect((await screen.findAllByText(text, {}, { timeout: 4000 }))[0]).toBeInTheDocument();
  });

  it('invoice viewer renders an own invoice', async () => {
    const invoices = await demoApi.memberPortal.invoices();
    if (!invoices[0]) return;
    renderAt(`/member/invoices/${invoices[0].id}`, '/member/invoices/:id', <MemberInvoiceViewer />);
    expect(await screen.findByText('Download PDF', {}, { timeout: 4000 })).toBeInTheDocument();
  });
});
