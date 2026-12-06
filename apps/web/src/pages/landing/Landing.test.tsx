import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import type { AppApi } from '@/lib/api/types';

// Records every API call outside the allow-list (auth bootstrap + public profile).
const calls: string[] = vi.hoisted(() => []);

vi.mock('@/lib/api/client', async () => {
  const { demoApi } = await import('@/lib/demo');
  const allowed = new Set(['auth', 'bootstrap', 'publicSite', 'mode']);
  const wrapped: Record<string, unknown> = {};
  for (const [ns, value] of Object.entries(demoApi)) {
    if (allowed.has(ns) || typeof value !== 'object' || value === null) { wrapped[ns] = value; continue; }
    wrapped[ns] = new Proxy(value as object, {
      get(target, prop, receiver) {
        const member = Reflect.get(target, prop, receiver);
        if (typeof member !== 'function') return member;
        return (...args: unknown[]) => { calls.push(`${ns}.${String(prop)}`); return (member as (...a: unknown[]) => unknown).apply(target, args); };
      },
    });
  }
  if (typeof demoApi.dashboard === 'function') wrapped.dashboard = (...args: unknown[]) => { calls.push('dashboard'); return (demoApi.dashboard as (...a: unknown[]) => unknown)(...args); };
  return { api: wrapped as unknown as AppApi, APP_MODE: 'demo' };
});

import Landing from './Landing';
import { LANDING_TITLE, gymJsonLd } from './use-landing-seo';

function renderLanding() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/']}>
        <AuthProvider>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<p>login screen</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => { calls.length = 0; });

// getAllByRole over the full landing DOM is slow in jsdom (3–5 s on a loaded machine): allow 15 s.
describe('Landing page', { timeout: 15_000 }, () => {
  it('renders without a session, with login, call, plans and contact', async () => {
    renderLanding();
    expect(await screen.findByRole('heading', { level: 1, name: /Nalasopara East/i })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /login/i })[0]).toHaveAttribute('href', '/login');
    expect(screen.getByRole('link', { name: /join — call us/i })).toHaveAttribute('href', 'tel:+917385541771');
    // Plans come from api.publicSite.profile (demo store plans)
    const plans = await screen.findByRole('region', { name: /simple plans/i });
    expect(within(plans).getAllByText(/₹/).length).toBeGreaterThan(0);
    // Contact
    const wa = screen.getAllByRole('link').find((a) => a.getAttribute('href')?.startsWith('https://wa.me/917385541771?text='));
    expect(wa).toBeTruthy();
    expect(screen.getByRole('link', { name: /^open in maps$/i }).getAttribute('href')).toContain('Damodar');
    // Second branch (owner, 2026-12-06): its own address card and Maps link.
    expect(screen.getAllByText('Rangade Fitness Point').length).toBeGreaterThan(0);
    // FAQ: visible questions match the FAQPage JSON-LD (Google requires structured data to match the page).
    const faq = gymJsonLd()['@graph'] as Array<{ '@type': unknown; mainEntity?: Array<{ name: string }> }>;
    const questions = faq.find((node) => node['@type'] === 'FAQPage')?.mainEntity ?? [];
    expect(questions.length).toBeGreaterThan(3);
    for (const question of questions) expect(screen.getByRole('heading', { name: question.name })).toBeTruthy();
    const branchMaps = screen.getByRole('link', { name: /open in maps: rangade fitness point/i }).getAttribute('href') ?? '';
    expect(decodeURIComponent(branchMaps)).toContain('Sai Drushti Apartment');
    expect(decodeURIComponent(branchMaps)).toContain('401209');
    expect(screen.getByText('rangadegymnasium@gmail.com')).toBeInTheDocument();
    // SEO
    expect(document.title).toBe(LANDING_TITLE);
    const ld = document.getElementById('gym-jsonld');
    expect(ld?.textContent).toContain('ExerciseGym');
    expect(ld?.textContent).not.toMatch(/rating|review/i);
  });

  it('shows store-style download buttons with coming-soon badges and the iOS instructions sheet', async () => {
    renderLanding();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getByText('Google Play — coming soon')).toBeInTheDocument();
    expect(screen.getByText('App Store — coming soon')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('download-ios'));
    expect(await screen.findByRole('dialog', { name: /add rangade to your home screen/i })).toBeInTheDocument();
  });

  it('never requests member, health, payment or other private data', async () => {
    renderLanding();
    await screen.findByRole('region', { name: /simple plans/i });
    expect(calls).toEqual([]);
  });
});
