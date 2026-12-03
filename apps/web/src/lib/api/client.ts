import { supabaseApi } from '@/lib/api/supabase';
import type { AppApi } from '@/lib/api/types';

const hasSupabaseConfig = Boolean(
  import.meta.env.VITE_SUPABASE_URL?.trim() && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim(),
);
const demoRequested = import.meta.env.VITE_DATA_MODE === 'demo';
const useDemo = import.meta.env.DEV && (demoRequested || !hasSupabaseConfig);

// Vite removes the development-only demo import and its seeded records from production builds.
export const api: AppApi = useDemo
  ? (await import('@/lib/demo')).demoApi
  : supabaseApi;

export const APP_MODE = api.mode;
