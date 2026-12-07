import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { api } from '@/lib/api/client';
import { gymToday } from '@/lib/dates';
import { peekWaterUndo, popWaterUndo, pushWaterUndo } from '@/lib/activity';
import * as health from '@/lib/health';
import { logCompletedDays } from '@/lib/health/step-log';
import { useAuth } from '@/app/auth-context';
import type { ActivityDay, ActivityRange } from '@/types/activity';

/** Live step counts refresh this often while a screen showing them is open. */
export const LIVE_STEPS_INTERVAL_MS = 45_000;

export const activityKeys = {
  all: ['activity'] as const,
  week: () => ['activity', 'week'] as const,
  health: () => ['activity', 'health'] as const,
  live: () => ['activity', 'live-steps'] as const,
};

/** The last 7 days from the server (history; today's steps are never stored there) plus goals. */
export function useActivityWeek() {
  return useQuery({ queryKey: activityKeys.week(), queryFn: () => api.activity.range() });
}

export interface HealthStatus {
  platform: health.HealthPlatform | null;
  availability: health.HealthAvailability;
  connected: boolean;
  /** Read access to steps (iOS: assumed once connected, HealthKit never tells). */
  steps: boolean;
  /** Write access to water. */
  water: boolean;
}

const WEB_STATUS: HealthStatus = { platform: null, availability: 'unsupported', connected: false, steps: false, water: false };

async function loadHealthStatus(): Promise<HealthStatus> {
  const platform = health.healthPlatform();
  if (!platform) return WEB_STATUS;
  const availability = await health.isAvailable();
  const connected = availability === 'available' && (await health.isConnected());
  if (!connected) return { platform, availability, connected: false, steps: false, water: false };
  const permissions = await health.checkPermissions().catch(() => ({ steps: false, water: false }));
  return { platform, availability, connected, ...permissions };
}

/** Never prompts: availability and existing grants only. */
export function useHealthStatus() {
  return useQuery({
    queryKey: activityKeys.health(),
    queryFn: loadHealthStatus,
    staleTime: 60_000,
    placeholderData: health.healthPlatform() ? undefined : WEB_STATUS,
  });
}

/**
 * Today's steps read live from the phone (never written to the server), refreshed every ~45 s while visible and
 * when the app returns to the foreground. Finished days are logged once on open/resume. Null when not connected.
 */
export function useLiveSteps(status: HealthStatus | undefined) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const enabled = Boolean(status?.connected && status.steps);
  const accountId = user?.id ?? null;

  const live = useQuery({
    queryKey: activityKeys.live(),
    queryFn: async () => {
      const today = gymToday();
      const [row] = await health.readDailySteps(today, today);
      return { day: today, steps: row?.steps ?? 0, readAt: new Date().toISOString() };
    },
    enabled,
    refetchInterval: LIVE_STEPS_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (!enabled || !accountId) return;
    const logDays = () => {
      void logCompletedDays(accountId, api.activity)
        .then((logged) => {
          if (logged > 0) void queryClient.invalidateQueries({ queryKey: activityKeys.week() });
        })
        .catch(() => undefined); // retried on the next open/resume
    };
    logDays();
    if (!Capacitor.isNativePlatform()) return;
    const handle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      void queryClient.invalidateQueries({ queryKey: activityKeys.live() });
      void queryClient.invalidateQueries({ queryKey: activityKeys.health() });
      logDays();
    });
    return () => {
      void handle.then((h) => h.remove()).catch(() => undefined);
    };
  }, [enabled, accountId, queryClient]);

  const data = live.data && live.data.day === gymToday() ? live.data : null;
  return { steps: enabled ? data?.steps ?? null : null, readAt: data?.readAt ?? null, isFetching: live.isFetching };
}

export type ConnectOutcome = 'connected' | 'denied' | 'not_installed' | 'update_required' | 'unavailable' | 'unsupported';

/** Asks for permission (only ever from a tap). */
export function useConnectHealth() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<ConnectOutcome> => {
      const availability = await health.isAvailable();
      if (availability !== 'available') return availability;
      const granted = await health.requestPermissions();
      return granted.steps ? 'connected' : 'denied';
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: activityKeys.health() });
      void queryClient.invalidateQueries({ queryKey: activityKeys.live() });
    },
  });
}

function mergeDay(range: ActivityRange | undefined, day: ActivityDay): ActivityRange | undefined {
  if (!range) return range;
  const days = range.days.some((d) => d.day === day.day) ? range.days.map((d) => (d.day === day.day ? day : d)) : [...range.days, day];
  return { ...range, days: days.sort((a, b) => a.day.localeCompare(b.day)) };
}

/** +ml for today (a real tap each time). Also saved to the phone's health app when allowed (best effort). */
export function useAddWater(status: HealthStatus | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ml: number) => {
      const day = await api.activity.addWater(ml);
      pushWaterUndo(ml, day.day);
      if (status?.connected && status.water) await health.writeWater(ml).catch(() => undefined);
      return day;
    },
    onSuccess: (day) => queryClient.setQueryData<ActivityRange>(activityKeys.week(), (range) => mergeDay(range, day)),
  });
}

/** Removes the newest quick-add of today (in the app only; the health app keeps its entry). */
export function useUndoWater() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const ml = peekWaterUndo();
      if (!ml) return null;
      const day = await api.activity.addWater(-ml);
      popWaterUndo(day.day);
      return { day, ml };
    },
    onSuccess: (result) => {
      if (result) queryClient.setQueryData<ActivityRange>(activityKeys.week(), (range) => mergeDay(range, result.day));
    },
  });
}
