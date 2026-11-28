import { AgendaEvent } from "../core/event";
import { CalDavHttpError } from "../connectors/caldav/caldav-connector";
import { SyncedCalendar } from "../settings/settings";
import { calendarOf, normalizeCalendarUrl } from "./calendar-scope";

export interface CalendarFetchFailure {
  calendar: SyncedCalendar;
  error: unknown;
}

export interface MultiFetchResult {
  server: AgendaEvent[];
  fetched: Set<string>;
  missing: CalendarFetchFailure[];
  failed: CalendarFetchFailure[];
  duplicateTitles: string[];
}

/** name 非空用 name,否则用 URL 最后一段(解码后)。 */
export function calendarDisplayName(cal: SyncedCalendar): string {
  if (cal.name) return cal.name;
  const last = cal.url.split("/").filter(Boolean).pop() ?? cal.url;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export async function fetchAllCalendars(
  fetchOne: (calendarUrl: string) => Promise<AgendaEvent[]>,
  calendars: SyncedCalendar[],
  defaultUrl: string,
  localHrefByUid: Map<string, string>,
): Promise<MultiFetchResult> {
  const fetched = new Set<string>();
  const missing: CalendarFetchFailure[] = [];
  const failed: CalendarFetchFailure[] = [];
  const results: { calUrl: string; events: AgendaEvent[] }[] = [];

  for (const calendar of calendars) {
    try {
      results.push({ calUrl: calendar.url, events: await fetchOne(calendar.url) });
      fetched.add(calendar.url);
    } catch (error) {
      const gone = error instanceof CalDavHttpError && (error.status === 404 || error.status === 410);
      (gone ? missing : failed).push({ calendar, error });
    }
  }

  // uid -> calendars (in list order) that returned it
  const uidCals = new Map<string, string[]>();
  for (const r of results) {
    for (const e of r.events) {
      const cals = uidCals.get(e.uid) ?? [];
      if (!cals.includes(r.calUrl)) cals.push(r.calUrl);
      uidCals.set(e.uid, cals);
    }
  }

  const urls = calendars.map((c) => c.url);
  const defaultNorm = normalizeCalendarUrl(defaultUrl);
  const winner = new Map<string, string>();
  const duplicateTitles: string[] = [];
  for (const [uid, cals] of uidCals) {
    if (cals.length < 2) continue;
    const localCal = calendarOf(localHrefByUid.get(uid) ?? "", urls);
    winner.set(
      uid,
      (localCal !== undefined && cals.includes(localCal) ? localCal : undefined) ??
        cals.find((c) => normalizeCalendarUrl(c) === defaultNorm) ??
        cals[0],
    );
  }

  const server: AgendaEvent[] = [];
  const titled = new Set<string>();
  for (const r of results) {
    for (const e of r.events) {
      const w = winner.get(e.uid);
      if (w === undefined || w === r.calUrl) {
        server.push(e);
      } else if (!titled.has(e.uid)) {
        titled.add(e.uid);
        duplicateTitles.push(e.title);
      }
    }
  }
  return { server, fetched, missing, failed, duplicateTitles };
}
