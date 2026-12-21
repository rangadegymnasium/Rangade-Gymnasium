/**
 * PII scrubbing for anything that leaves the device or the clipboard as "error details":
 * error messages, stack frames and route paths. Members' names, phone numbers, emails, UTRs,
 * invoice-share tokens, ids and health/finance values must never be reported (TSD 13/14, DPDP).
 */

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const BEARER = /\b(bearer|apikey|access_token|refresh_token|token|key|secret|password)([=:\s]+)[^\s&"']+/gi;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;
// Phone numbers (+91 98..., 10-digit), UTRs (12 digits), amounts, member codes with digits — any run of 4+ digits.
const DIGITS = /\+?\d[\d\s-]{2,}\d/g;
const UPI_VPA = /\b[\w.-]{2,256}@[a-z]{2,64}\b/gi;

export function scrubText(input: string | undefined | null, maxLength = 500): string {
  if (!input) return '';
  return String(input)
    .replace(JWT, '[jwt]')
    .replace(BEARER, '$1$2[redacted]')
    .replace(EMAIL, '[email]')
    .replace(UPI_VPA, '[vpa]')
    .replace(UUID, '[id]')
    .replace(LONG_TOKEN, '[token]')
    .replace(DIGITS, '[n]')
    .slice(0, maxLength);
}

/** Route path with dynamic segments and the query/hash removed: /admin/members/<uuid>?q=ravi → /admin/members/:id */
export function scrubPath(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? '';
  return path
    .split('/')
    .map((segment, index, all) => {
      if (!segment) return segment;
      // Public invoice links (/i/<token>) and any other opaque or numeric segment.
      if (all[index - 1] === 'i') return ':token';
      if (/\d/.test(segment) || segment.length > 40) return ':id';
      return segment;
    })
    .join('/');
}

/** Scrubs a full URL (keeps origin + scrubbed path, drops query and hash). */
export function scrubUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    return `${parsed.origin}${scrubPath(parsed.pathname)}`;
  } catch {
    return scrubText(url, 200);
  }
}

export interface SafeErrorDetails {
  app: string;
  version: string;
  build: string;
  time: string;
  route: string;
  error: string;
  message: string;
  code?: string;
  stack?: string;
  userAgent: string;
  online: boolean;
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string') {
    return (error as { code: string }).code.slice(0, 40);
  }
  return undefined;
}

/** Error summary that is safe to copy into a support message or send to Sentry (no PII, no data values). */
export function safeErrorDetails(error: unknown): SafeErrorDetails {
  const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown error');
  const stack = err.stack
    ?.split('\n')
    .slice(0, 8)
    .map((line) => scrubText(line.replace(/https?:\/\/[^/\s)]+/g, ''), 200))
    .join('\n');
  return {
    app: 'Rangade Gymnasium',
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev',
    build: typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev',
    time: new Date().toISOString(),
    route: typeof window !== 'undefined' ? scrubPath(window.location.pathname) : '',
    error: err.name || 'Error',
    message: scrubText(err.message, 300),
    code: errorCode(error),
    stack,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 200) : '',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  };
}

export function formatErrorDetails(details: SafeErrorDetails): string {
  return [
    `${details.app} ${details.version} (${details.build})`,
    `Time: ${details.time}`,
    `Screen: ${details.route}`,
    `Error: ${details.error}${details.code ? ` [${details.code}]` : ''}: ${details.message}`,
    `Online: ${details.online ? 'yes' : 'no'}`,
    `Browser: ${details.userAgent}`,
    details.stack ? `\n${details.stack}` : '',
  ].join('\n').trim();
}
