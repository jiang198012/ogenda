import type { OgendaSettings, SyncedCalendar } from "./settings";
import { normalizeCalendarUrl } from "../sync/calendar-scope";
import type { DiscoveredCalendar } from "../connectors/caldav/parse-calendar-list";

export type CalendarSettings = Pick<OgendaSettings, "icloudCalendars" | "icloudDefaultCalendarUrl" | "icloudCalUrl">;

const same = (a: string, b: string) => normalizeCalendarUrl(a) === normalizeCalendarUrl(b);
const HEX = /^#[0-9a-f]{6}$/i;
const hexOrUndef = (v: unknown): string | undefined => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : undefined);

export interface CalendarCategory { url: string; category: string; color?: string }

export function sameCategory(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Calendars with a non-empty category; a missing category counts as "". */
export function toCalendarCategories(cals: SyncedCalendar[]): CalendarCategory[] {
  const out: CalendarCategory[] = [];
  for (const c of cals) {
    const category = (c.category ?? "").trim();
    if (category === "") continue;
    const color = c.colorOverride ?? c.color;
    out.push(color ? { url: c.url, category, color } : { url: c.url, category });
  }
  return out;
}

export function calendarCategories(s: Pick<OgendaSettings, "syncProvider" | "icloudCalendars">): CalendarCategory[] {
  return s.syncProvider === "icloud" ? toCalendarCategories(s.icloudCalendars) : [];
}

export function calendarForCategory(name: string | undefined, cals: CalendarCategory[]): CalendarCategory | undefined {
  if (name === undefined || name.trim() === "") return undefined;
  return cals.find((c) => sameCategory(c.category, name));
}

const categoryTaken = (list: SyncedCalendar[], category: string, exceptIndex: number) =>
  list.some((c, i) => i !== exceptIndex && (c.category ?? "").trim() !== "" && sameCategory(c.category, category));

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
      const cal: SyncedCalendar = {
        url: r.url,
        name: typeof r.name === "string" ? r.name : "",
        category: typeof r.category === "string" ? r.category.trim() : "",
      };
      const color = hexOrUndef(r.color);
      const colorOverride = hexOrUndef(r.colorOverride);
      if (color) cal.color = color;
      if (colorOverride) cal.colorOverride = colorOverride;
      calendars.push(cal);
    }
    for (let i = 0; i < calendars.length; i++) {
      if (calendars[i].category !== "" && categoryTaken(calendars.slice(0, i), calendars[i].category, -1)) calendars[i].category = "";
    }
  }
  if (calendars.length === 0 && legacyUrl !== "") calendars.push({ url: legacyUrl, name: "", category: "" });
  const s: CalendarSettings = { icloudCalendars: calendars, icloudDefaultCalendarUrl: "", icloudCalUrl: legacyUrl };
  if (calendars.length > 0) {
    const i = typeof rawDefault === "string" ? indexOfUrl(calendars, rawDefault) : -1;
    s.icloudDefaultCalendarUrl = calendars[i >= 0 ? i : 0].url;
    mirror(s);
  }
  return s;
}

/** Check/uncheck a calendar; the first checked calendar becomes the default. */
export function setCalendarChecked(s: CalendarSettings, cal: { url: string; name: string; color?: string }, checked: boolean): void {
  const i = indexOfUrl(s.icloudCalendars, cal.url);
  if (checked) {
    if (i < 0) {
      const wasEmpty = s.icloudCalendars.length === 0;
      const name = cal.name.trim();
      const category = name === "" || categoryTaken(s.icloudCalendars, name, -1) ? "" : name;
      const entry: SyncedCalendar = { url: cal.url, name: cal.name, category };
      if (cal.color) entry.color = cal.color;
      s.icloudCalendars.push(entry);
      if (wasEmpty) s.icloudDefaultCalendarUrl = cal.url;
    } else {
      if (cal.name !== "") s.icloudCalendars[i].name = cal.name;
      if (cal.color) s.icloudCalendars[i].color = cal.color;
    }
  } else if (i >= 0) {
    s.icloudCalendars.splice(i, 1);
    if (same(s.icloudDefaultCalendarUrl, cal.url)) {
      s.icloudDefaultCalendarUrl = s.icloudCalendars[0]?.url ?? "";
    }
  }
  mirror(s);
}

/** Trimmed category; false (no change) when another checked calendar already uses it. */
export function setCalendarCategory(s: CalendarSettings, url: string, category: string): boolean {
  const i = indexOfUrl(s.icloudCalendars, url);
  if (i < 0) return false;
  const next = category.trim();
  if (next !== "" && categoryTaken(s.icloudCalendars, next, i)) return false;
  s.icloudCalendars[i].category = next;
  return true;
}

/** Store the user's picked color (lowercase) as the override. */
export function setCalendarColor(s: CalendarSettings, url: string, hex: string): void {
  const i = indexOfUrl(s.icloudCalendars, url);
  if (i >= 0) s.icloudCalendars[i].colorOverride = hex.trim().toLowerCase();
}

/**
 * Copy display names and server colors from a discovery run onto saved calendars (migrated or
 * hand-typed entries are saved with an empty name). Never touches category or colorOverride.
 * Returns true when any name or color changed.
 */
export function refreshFromDiscovery(s: CalendarSettings, discovered: DiscoveredCalendar[]): boolean {
  let changed = false;
  for (const saved of s.icloudCalendars) {
    const found = discovered.find((d) => same(d.url, saved.url));
    if (!found) continue;
    if (found.name !== "" && found.name !== saved.name) {
      saved.name = found.name;
      changed = true;
    }
    if (found.color && found.color !== saved.color) {
      saved.color = found.color;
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
    s.icloudCalendars.push({ url: next, name: "", category: "" });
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
    if (dup !== cur) s.icloudCalendars[cur] = { url: next, name: "", category: "" };
    else s.icloudCalendars[cur].url = next;
    s.icloudDefaultCalendarUrl = next;
  }
  mirror(s);
}
