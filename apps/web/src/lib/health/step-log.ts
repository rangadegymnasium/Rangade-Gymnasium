import { addDaysToDate, gymToday } from '@/lib/dates';
import { completedDaysToLog } from '@/lib/activity';
import type { ActivityApi } from '@/types/activity';
import * as health from './index';

/** How far back finished days are picked up (Health Connect reads about 30 days; a week is plenty). */
export const LOG_WINDOW_DAYS = 7;

type HealthDeps = Pick<typeof health, 'healthPlatform' | 'readDailySteps' | 'getLastLoggedDay' | 'setLastLoggedDay'>;

const inFlight = new Map<string, Promise<number>>();

/**
 * Logs each COMPLETED day's step total (yesterday and earlier, last 7 days, IST dates) to the gym server once.
 * Today's count is never sent. Cheap to call often: when this device already logged through yesterday it
 * returns without reading the health store or calling the server. The server also ignores a day it already has.
 * Returns the number of days the server stored.
 */
export function logCompletedDays(accountId: string, api: Pick<ActivityApi, 'logSteps'>, deps: HealthDeps = health, today = gymToday()): Promise<number> {
  const running = inFlight.get(accountId);
  if (running) return running;
  const task = (async () => {
    const source = deps.healthPlatform();
    if (!source) return 0;
    const yesterday = addDaysToDate(today, -1);
    const lastLogged = await deps.getLastLoggedDay(accountId);
    if (lastLogged && lastLogged >= yesterday) return 0;
    const daily = await deps.readDailySteps(addDaysToDate(today, -LOG_WINDOW_DAYS), yesterday);
    const days = completedDaysToLog(daily, source, { today, lastLoggedDay: lastLogged, windowDays: LOG_WINDOW_DAYS });
    let logged = 0;
    if (days.length > 0) logged = (await api.logSteps(days)).logged;
    if (daily.length > 0) await deps.setLastLoggedDay(accountId, yesterday);
    return logged;
  })().finally(() => inFlight.delete(accountId));
  inFlight.set(accountId, task);
  return task;
}
