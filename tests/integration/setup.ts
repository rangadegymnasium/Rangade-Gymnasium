import { vi } from 'vitest';
import { installFetchBridge, memorySessionStorage } from './harness';

// The adapter's session storage (Capacitor secure storage / localStorage) is
// replaced with memory; the harness writes a session there to "sign in".
vi.mock('@/app/session-storage', () => ({ supabaseSessionStorage: memorySessionStorage }));

installFetchBridge();
