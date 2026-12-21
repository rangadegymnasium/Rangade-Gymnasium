/**
 * Forced-update rules (pure; app/update-gate.tsx does the I/O).
 *
 * Every build publishes /version.json ({ version, build }) next to index.html (vite.config.ts).
 *  - Web / installed PWA: a different `build` on the server means a new deploy is live -> the open tab must reload.
 *  - Android app (sideloaded APK): the bundle is frozen inside the APK, so it compares its own app version with the
 *    server `version`; any newer server version blocks the app immediately. It retries while a newly published release
 *    asset is still uploading, then becomes a download action. iOS has no distribution channel yet, so it is never blocked.
 */

export interface RemoteVersion {
  version: string;
  build: string;
}

export const REPO_RELEASES = 'https://github.com/rangadegymnasium/Rangade-Gymnasium/releases';
export const APK_ASSET = 'rangade-gymnasium.apk';
export const VERSION_PATH = '/version.json';

/** Direct download of the APK attached to release tag v<version> (release.yml uploads it). */
export function apkUrl(version: string): string {
  return `${REPO_RELEASES}/download/v${encodeURIComponent(version)}/${APK_ASSET}`;
}

/** Parses "1.2.3" / "v1.2.3" into numbers; null for anything else. */
export function parseVersion(value: unknown): [number, number, number] | null {
  if (typeof value !== 'string') return null;
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(value.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** -1 / 0 / 1 like a comparator; null when either side is not X.Y.Z. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Validates the JSON body of /version.json. */
export function parseRemoteVersion(body: unknown): RemoteVersion | null {
  if (!body || typeof body !== 'object') return null;
  const { version, build } = body as Record<string, unknown>;
  if (!parseVersion(version) || typeof build !== 'string' || !/^[\w.-]{1,64}$/.test(build)) return null;
  return { version: (version as string).trim(), build };
}

/** Web/PWA: reload required when the server runs another build (never for dev/unknown local builds). */
export function webUpdateRequired(local: RemoteVersion, remote: RemoteVersion | null): boolean {
  if (!remote || !local.build || local.build === 'dev' || local.build === 'it') return false;
  return remote.build !== local.build;
}

/** Android: candidate update when the server version is strictly newer than the installed app. */
export function nativeUpdateCandidate(installedVersion: string, remote: RemoteVersion | null): string | null {
  if (!remote) return null;
  return compareVersions(installedVersion, remote.version) === -1 ? remote.version : null;
}
