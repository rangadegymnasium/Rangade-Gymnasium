import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AuthUser } from '@/types/domain';
import { LANGUAGE_STORAGE_KEY, getLanguage, setLanguage } from '@/lib/i18n';
import { resetLanguageForTests } from '@/lib/i18n/store';

const auth = vi.hoisted(() => ({
  user: null as AuthUser | null,
  refresh: vi.fn(async () => undefined),
}));
const setPreferredLanguage = vi.hoisted(() => vi.fn(async (_language: string) => undefined));

vi.mock('@/app/auth-context', () => ({
  useAuth: () => ({ user: auth.user, refresh: auth.refresh }),
}));
vi.mock('@/lib/api/client', () => ({
  api: { auth: { setPreferredLanguage } },
}));

const { LanguageMenu, LanguageSection } = await import('./language-picker');
const { LanguageRoot } = await import('@/app/language');

function user(preferred: AuthUser['preferred_language']): AuthUser {
  return {
    id: 'u1', email: 'm@example.test', display_name: 'Asha', role: 'member', account_status: 'active', gym_id: 'g1',
    member_id: 'm1', staff_id: null, permissions: {} as AuthUser['permissions'], preferred_language: preferred,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetLanguageForTests();
  auth.user = null;
  auth.refresh.mockClear();
  setPreferredLanguage.mockReset();
  setPreferredLanguage.mockResolvedValue(undefined);
});

describe('LanguageSection', () => {
  it('shows each language in its own script and saves the choice to the profile', async () => {
    auth.user = user('en');
    render(<LanguageSection />);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => radio.textContent)).toEqual(['English', 'हिन्दी', 'मराठी']);
    expect(screen.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('radio', { name: 'मराठी' }));
    await waitFor(() => expect(setPreferredLanguage).toHaveBeenCalledWith('mr'));
    expect(getLanguage()).toBe('mr');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('mr');
    expect(auth.refresh).toHaveBeenCalled();
    expect(await screen.findByText('ॲपची भाषा')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'मराठी' })).toHaveAttribute('aria-checked', 'true');
  });

  it('keeps the new language on this device when the profile save fails', async () => {
    auth.user = user(null);
    setPreferredLanguage.mockRejectedValueOnce(new Error('offline'));
    render(<LanguageSection />);
    fireEvent.click(screen.getByRole('radio', { name: 'हिन्दी' }));
    await waitFor(() => expect(setPreferredLanguage).toHaveBeenCalledWith('hi'));
    expect(getLanguage()).toBe('hi');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('hi');
  });
});

describe('LanguageMenu (sign-in screen)', () => {
  it('switches language before sign-in without calling the server', async () => {
    render(<LanguageMenu />);
    const trigger = screen.getByTestId('language-menu');
    expect(trigger).toHaveTextContent('English');
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'हिन्दी' }));
    await waitFor(() => expect(getLanguage()).toBe('hi'));
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('hi');
    expect(setPreferredLanguage).not.toHaveBeenCalled();
    expect(screen.getByTestId('language-menu')).toHaveTextContent('हिन्दी');
  });
});

describe('LanguageRoot', () => {
  it('applies the language saved on the profile at sign-in', async () => {
    auth.user = user('mr');
    render(<LanguageRoot><p>child</p></LanguageRoot>);
    await waitFor(() => expect(getLanguage()).toBe('mr'));
    expect(document.documentElement.lang).toBe('mr');
    expect(setPreferredLanguage).not.toHaveBeenCalled();
  });

  it('an account that never chose one adopts the language picked before sign-in', async () => {
    await setLanguage('hi');
    auth.user = user(null);
    render(<LanguageRoot><p>child</p></LanguageRoot>);
    await waitFor(() => expect(setPreferredLanguage).toHaveBeenCalledWith('hi'));
    expect(getLanguage()).toBe('hi');
  });

  it('re-mounts its children when the language changes', async () => {
    let mounts = 0;
    function Child() {
      useEffect(() => { mounts += 1; }, []);
      return null;
    }
    render(<LanguageRoot><Child /></LanguageRoot>);
    expect(mounts).toBe(1);
    await act(async () => { await setLanguage('mr'); });
    expect(mounts).toBe(2);
  });
});
