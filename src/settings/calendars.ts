import type { OgendaSettings, SyncedCalendar } from "./settings";
import { normalizeCalendarUrl } from "../sync/calendar-scope";

export type CalendarSettings = Pick<OgendaSettings, "icloudCalendars" | "icloudDefaultCalendarUrl" | "icloudCalUrl">;

const same = (a: string, b: string) => normalizeCalendarUrl(a) === normalizeCalendarUrl(b);
const indexOfUrl = (list: SyncedCalendar[], url: string) => list.findIndex((c) => same(c.url, url));

/** Keep `icloudCalUrl` (read by the single-calendar sync path) mirroring the default calendar. */
function mirror(s: CalendarSettings): void {
  s.icloudCalUrl = s.icloudDefaultCalendarUrl;
}

/** Clean persisted calendar settings and migrate the legacy single `icloudCalUrl` into the list. */
export function sanitizeCalendarSettings(rawCalendars: unknown, rawDefault: unknown, legacyUrl: string): CalendarSettings {
  const calendars: SyncedCalendar[] = [];
  if (Array.isArray(rawCalendars)) {
    for (const item of rawCalendars) {
      const r = (item ?? {}) as Record<string, unknown>;
      if (typeof r.url !== "string" || r.url.trim() === "") continue;
      if (indexOfUrl(calendars, r.url) >= 0) continue;
      calendars.push({ url: r.url, name: typeof r.name === "string" ? r.name : "" });
    }
  }
  if (calendars.length === 0 && legacyUrl !== "") calendars.push({ url: legacyUrl, name: "" });
  const s: CalendarSettings = { icloudCalendars: calendars, icloudDefaultCalendarUrl: "", icloudCalUrl: legacyUrl };
  if (calendars.length > 0) {
    const i = typeof rawDefault === "string" ? indexOfUrl(calendars, rawDefault) : -1;
    s.icloudDefaultCalendarUrl = calendars[i >= 0 ? i : 0].url;
    mirror(s);
  }
  return s;
}

/** Check/uncheck a calendar; the first checked calendar becomes the default. */
export function setCalendarChecked(s: CalendarSettings, cal: SyncedCalendar, checked: boolean): void {
  const i = indexOfUrl(s.icloudCalendars, cal.url);
  if (checked) {
    if (i < 0) {
      const wasEmpty = s.icloudCalendars.length === 0;
      s.icloudCalendars.push({ url: cal.url, name: cal.name });
      if (wasEmpty) s.icloudDefaultCalendarUrl = cal.url;
    } else if (cal.name !== "") {
      s.icloudCalendars[i].name = cal.name;
    }
  } else if (i >= 0) {
    s.icloudCalendars.splice(i, 1);
    if (same(s.icloudDefaultCalendarUrl, cal.url)) {
      s.icloudDefaultCalendarUrl = s.icloudCalendars[0]?.url ?? "";
    }
  }
  mirror(s);
}

/**
 * Copy display names from a discovery run onto saved calendars (migrated or hand-typed
 * entries are saved with an empty name). Returns true when any name changed.
 */
export function refreshCalendarNames(s: CalendarSettings, discovered: SyncedCalendar[]): boolean {
  let changed = false;
  for (const saved of s.icloudCalendars) {
    const found = discovered.find((d) => same(d.url, saved.url));
    if (found && found.name !== "" && found.name !== saved.name) {
      saved.name = found.name;
      changed = true;
    }
  }
  return changed;
}

/** Set the default calendar; urls not in the checked list are ignored. */
export function setDefaultCalendar(s: CalendarSettings, url: string): void {
  const i = indexOfUrl(s.icloudCalendars, url);
  if (i < 0) return;
  s.icloudDefaultCalendarUrl = s.icloudCalendars[i].url;
  mirror(s);
}

/** Manually typed calendar URL: replaces the default entry (or becomes the only one). */
export function setManualDefaultUrl(s: CalendarSettings, url: string): void {
  const next = url.trim();
  if (next === "") return;
  if (s.icloudCalendars.length === 0) {
    s.icloudCalendars.push({ url: next, name: "" });
    s.icloudDefaultCalendarUrl = next;
    mirror(s);
    return;
  }
  const cur = Math.max(0, indexOfUrl(s.icloudCalendars, s.icloudDefaultCalendarUrl));
  const dup = indexOfUrl(s.icloudCalendars, next);
  if (dup >= 0 && dup !== cur) {
    s.icloudCalendars.splice(cur, 1);
    s.icloudDefaultCalendarUrl = s.icloudCalendars[dup > cur ? dup - 1 : dup].url;
  } else {
    s.icloudCalendars[cur] = { url: next, name: dup === cur ? s.icloudCalendars[cur].name : "" };
    s.icloudDefaultCalendarUrl = next;
  }
  mirror(s);
}
