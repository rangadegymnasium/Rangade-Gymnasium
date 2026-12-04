import { describe, expect, it } from 'vitest';
import { apkUrl, compareVersions, nativeUpdateCandidate, parseRemoteVersion, parseVersion, webUpdateRequired } from './update-check';

describe('update-check', () => {
  it('parses and compares X.Y.Z versions numerically', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('1.2.3-beta')).toBeNull();
    expect(compareVersions('1.9.0', '1.10.0')).toBe(-1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareVersions('1.0.0', 'v1.0.0')).toBe(0);
    expect(compareVersions('x', '1.0.0')).toBeNull();
  });

  it('validates /version.json bodies', () => {
    expect(parseRemoteVersion({ version: '1.1.0', build: 'abc1234' })).toEqual({ version: '1.1.0', build: 'abc1234' });
    expect(parseRemoteVersion({ version: '1.1', build: 'abc' })).toBeNull();
    expect(parseRemoteVersion({ version: '1.1.0', build: '<script>' })).toBeNull();
    expect(parseRemoteVersion('<!doctype html>')).toBeNull();
    expect(parseRemoteVersion(null)).toBeNull();
  });

  it('forces a web reload only when the server runs a different build', () => {
    const local = { version: '1.0.0', build: 'aaa1111' };
    expect(webUpdateRequired(local, { version: '1.0.0', build: 'bbb2222' })).toBe(true);
    expect(webUpdateRequired(local, { version: '1.0.0', build: 'aaa1111' })).toBe(false);
    expect(webUpdateRequired(local, null)).toBe(false);
    expect(webUpdateRequired({ version: '1.0.0', build: 'dev' }, { version: '1.0.0', build: 'bbb2222' })).toBe(false);
  });

  it('asks Android to update only for a strictly newer release', () => {
    expect(nativeUpdateCandidate('1.0.0', { version: '1.1.0', build: 'x' })).toBe('1.1.0');
    expect(nativeUpdateCandidate('1.1.0', { version: '1.1.0', build: 'x' })).toBeNull();
    expect(nativeUpdateCandidate('1.2.0', { version: '1.1.0', build: 'x' })).toBeNull();
    expect(nativeUpdateCandidate('garbage', { version: '1.1.0', build: 'x' })).toBeNull();
    expect(nativeUpdateCandidate('1.0.0', null)).toBeNull();
  });

  it('links to the APK attached to the matching release tag', () => {
    expect(apkUrl('1.1.0')).toBe('https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/download/v1.1.0/rangade-gymnasium.apk');
  });
});
