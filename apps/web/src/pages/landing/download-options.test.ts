import { describe, expect, it } from 'vitest';
import { androidButton, detectPlatform, downloadButtons, iosButton } from './download-options';

const none = { android_url: null, play_store_url: null, app_store_url: null, ios_url: null };
const android = { platform: 'android' as const, canPromptInstall: false };
const ios = { platform: 'ios' as const, canPromptInstall: false };

describe('detectPlatform', () => {
  it('detects Android, iPhone, iPadOS and desktop', () => {
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120')).toBe('android');
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', 0)).toBe('desktop');
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
  });
});

describe('android download button', () => {
  it('uses the PWA install prompt when no links are set and the browser offers it', () => {
    const b = androidButton(none, { platform: 'android', canPromptInstall: true });
    expect(b.action).toEqual({ type: 'install-prompt' });
    expect(b.title).toBe('Install app');
    expect(b.badge).toBe('Google Play — coming soon');
    expect(b.recommended).toBe(true);
  });

  it('falls back to install instructions without a prompt event', () => {
    expect(androidButton(none, android).action).toEqual({ type: 'instructions', sheet: 'android' });
    expect(androidButton(null, android).action).toEqual({ type: 'instructions', sheet: 'android' });
  });

  it('links to the APK when only the APK is set, keeping the coming-soon badge', () => {
    const b = androidButton({ ...none, android_url: 'https://example.com/rangade.apk' }, android);
    expect(b.action).toEqual({ type: 'link', href: 'https://example.com/rangade.apk' });
    expect(b.badge).toBe('Google Play — coming soon');
  });

  it('prefers Google Play and keeps the APK as a secondary link', () => {
    const b = androidButton({ ...none, android_url: 'https://example.com/a.apk', play_store_url: 'https://play.google.com/store/apps/details?id=x' }, android);
    expect(b.action).toEqual({ type: 'link', href: 'https://play.google.com/store/apps/details?id=x' });
    expect(b.title).toBe('Google Play');
    expect(b.badge).toBeNull();
    expect(b.secondary?.href).toBe('https://example.com/a.apk');
  });

  it('ignores non-https links', () => {
    expect(androidButton({ ...none, play_store_url: 'javascript:alert(1)', android_url: 'http://x.example/a.apk' }, android).action.type).toBe('instructions');
  });
});

describe('ios download button', () => {
  it('shows Add to Home Screen instructions with an App Store coming-soon badge by default', () => {
    const b = iosButton(none, ios);
    expect(b.title).toBe('Add to Home Screen');
    expect(b.action).toEqual({ type: 'instructions', sheet: 'ios' });
    expect(b.badge).toBe('App Store — coming soon');
  });

  it('never uses the Android install prompt on iOS', () => {
    expect(iosButton(none, { platform: 'ios', canPromptInstall: true }).action.type).toBe('instructions');
  });

  it('links to TestFlight, then App Store when set', () => {
    expect(iosButton({ ...none, ios_url: 'https://testflight.apple.com/join/abc' }, ios).action).toEqual({ type: 'link', href: 'https://testflight.apple.com/join/abc' });
    const store = iosButton({ ...none, ios_url: 'https://testflight.apple.com/join/abc', app_store_url: 'https://apps.apple.com/in/app/id1' }, ios);
    expect(store.action).toEqual({ type: 'link', href: 'https://apps.apple.com/in/app/id1' });
    expect(store.badge).toBeNull();
  });
});

describe('downloadButtons', () => {
  it('puts the visitor platform first', () => {
    expect(downloadButtons(none, ios).map((b) => b.id)).toEqual(['ios', 'android']);
    expect(downloadButtons(none, android).map((b) => b.id)).toEqual(['android', 'ios']);
    const desktop = downloadButtons(none, { platform: 'desktop', canPromptInstall: false });
    expect(desktop.map((b) => b.id)).toEqual(['android', 'ios']);
    expect(desktop.every((b) => !b.recommended)).toBe(true);
  });
});
