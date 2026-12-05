import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalisePublicAppUrl, publicAppUrl } from '@/app/config';
import { createSupabaseWhatsappApi, pickShareBaseUrl, shareBaseUrl } from './whatsapp';

const PUBLIC = 'https://rangade-gymnasium.vercel.app';
type CapWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } };

afterEach(() => {
  delete (window as CapWindow).Capacitor;
});

describe('publicAppUrl', () => {
  it('defaults to the public web app', () => {
    expect(publicAppUrl).toBe(PUBLIC);
  });
  it('accepts only an https origin, trimming trailing slashes', () => {
    expect(normalisePublicAppUrl(' https://gym.example.in/ ')).toBe('https://gym.example.in');
    expect(normalisePublicAppUrl('https://gym.example.in:8443')).toBe('https://gym.example.in:8443');
    expect(normalisePublicAppUrl('http://gym.example.in')).toBeNull();
    expect(normalisePublicAppUrl('https://gym.example.in/app')).toBeNull();
    expect(normalisePublicAppUrl('')).toBeNull();
    expect(normalisePublicAppUrl(undefined)).toBeNull();
  });
});

describe('invoice share base URL', () => {
  it('uses the site origin on the web', () => {
    expect(pickShareBaseUrl({ protocol: 'https:', origin: 'https://rangade-gymnasium.vercel.app' }, false, 'https://fallback.example')).toBe('https://rangade-gymnasium.vercel.app');
    expect(pickShareBaseUrl({ protocol: 'http:', origin: 'http://localhost:5173' }, false, PUBLIC)).toBe('http://localhost:5173');
  });
  it('falls back to the public web app in the native app', () => {
    expect(pickShareBaseUrl({ protocol: 'https:', origin: 'https://localhost' }, true, PUBLIC)).toBe(PUBLIC);
    // Android WebView origin even if the Capacitor bridge is not detected
    expect(pickShareBaseUrl({ protocol: 'https:', origin: 'https://localhost' }, false, PUBLIC)).toBe(PUBLIC);
    expect(pickShareBaseUrl({ protocol: 'capacitor:', origin: 'capacitor://localhost' }, false, PUBLIC)).toBe(PUBLIC);
  });
  it('never sends null, so sharing works without a portal URL in Settings', () => {
    (window as CapWindow).Capacitor = { isNativePlatform: () => true };
    expect(shareBaseUrl()).toBe(PUBLIC);
  });
  it('passes the base URL to whatsapp_message_for_invoice', async () => {
    (window as CapWindow).Capacitor = { isNativePlatform: () => true };
    const rpc = vi.fn().mockResolvedValue({});
    await createSupabaseWhatsappApi(rpc as never).messageForInvoice('inv-1');
    expect(rpc).toHaveBeenCalledWith('whatsapp_message_for_invoice', { p_invoice_id: 'inv-1', p_base_url: PUBLIC });
  });
});
