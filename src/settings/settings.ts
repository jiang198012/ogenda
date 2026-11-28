import { sanitizeCalendarSettings } from "./calendars";
import { TimeSegment, sanitizeSegment, defaultTimeSegments } from "../agenda-panel/time-segments";

/** A checked iCloud calendar (url keeps the original string; compare via normalizeCalendarUrl). */
export interface SyncedCalendar {
  url: string;
  name: string;
  /** 对应分类,trim 后保存;"" = 不对应。1.4.0 存下的条目没有这个字段,读入时补 ""。 */
  category: string;
  /** 服务器颜色快照(#rrggbb 小写),获取日历时刷新。 */
  color?: string;
  /** 用户在设置页取色器选的颜色(#rrggbb 小写),优先于 color,不会被服务器值替换。 */
  colorOverride?: string;
}

export interface OgendaSettings {
  storageFolder: string;
  syncOnStartup: boolean;
  // --- iCloud CalDAV (D0 spike) ---
  icloudUser: string;
  icloudAppPassword: string;
  /** Mirrors icloudCalendars default; kept for the single-calendar sync path. */
  icloudCalUrl: string;
  /** Only the checked calendars. */
  icloudCalendars: SyncedCalendar[];
  icloudDefaultCalendarUrl: string;
  syncProvider: "none" | "icloud" | "caldav" | "ics";
  caldavUrl: string;
  caldavUser: string;
  caldavPass: string;
  icsUrl: string;
  /** IANA timezone name (e.g. "America/Los_Angeles"); empty = use the system timezone. */
  timezone: string;
  language: "auto" | "zh" | "en";
  /** Default category for new events; empty means fall back to the language-aware default. */
  defaultCategory: string;
  /** Master switch for in-Obsidian event reminders (a 30s timer only runs while enabled). */
  remindersEnabled: boolean;
  /** Default reminder offset in minutes for NEW events; -1 = no default reminder. */
  defaultReminderMinutes: number;
  /** 时间线分区(周/日视图背景时间段填充色);空数组 = 不显示。 */
  timeSegments: TimeSegment[];
}

export const DEFAULT_SETTINGS: OgendaSettings = {
  storageFolder: "Agenda",
  syncOnStartup: false,
  icloudUser: "",
  icloudAppPassword: "",
  icloudCalUrl: "",
  icloudCalendars: [],
  icloudDefaultCalendarUrl: "",
  syncProvider: "none",
  caldavUrl: "",
  caldavUser: "",
  caldavPass: "",
  icsUrl: "",
  timezone: "",
  language: "auto",
  defaultCategory: "",
  remindersEnabled: false,
  defaultReminderMinutes: -1,
  timeSegments: defaultTimeSegments(),
};

export function sanitizeSettings(raw: unknown): OgendaSettings {
  const r = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const lang = (v: unknown): "auto" | "zh" | "en" => (v === "zh" || v === "en" ? v : "auto");
  const provider = (v: unknown): OgendaSettings["syncProvider"] =>
    v === "icloud" || v === "caldav" || v === "ics" ? v : "none";
  const cal = sanitizeCalendarSettings(
    r.icloudCalendars,
    r.icloudDefaultCalendarUrl,
    str(r.icloudCalUrl, DEFAULT_SETTINGS.icloudCalUrl),
  );
  return {
    storageFolder: str(r.storageFolder, DEFAULT_SETTINGS.storageFolder),
    syncOnStartup: bool(r.syncOnStartup, DEFAULT_SETTINGS.syncOnStartup),
    icloudUser: str(r.icloudUser, DEFAULT_SETTINGS.icloudUser),
    icloudAppPassword: str(r.icloudAppPassword, DEFAULT_SETTINGS.icloudAppPassword),
    icloudCalUrl: cal.icloudCalUrl,
    icloudCalendars: cal.icloudCalendars,
    icloudDefaultCalendarUrl: cal.icloudDefaultCalendarUrl,
    syncProvider: provider(r.syncProvider),
    caldavUrl: str(r.caldavUrl, ""),
    caldavUser: str(r.caldavUser, ""),
    caldavPass: str(r.caldavPass, ""),
    icsUrl: str(r.icsUrl, ""),
    timezone: str(r.timezone, DEFAULT_SETTINGS.timezone),
    language: lang(r.language),
    defaultCategory: str(r.defaultCategory, DEFAULT_SETTINGS.defaultCategory),
    remindersEnabled: bool(r.remindersEnabled, DEFAULT_SETTINGS.remindersEnabled),
    defaultReminderMinutes:
      typeof r.defaultReminderMinutes === "number" && r.defaultReminderMinutes >= -1
        ? Math.round(r.defaultReminderMinutes)
        : DEFAULT_SETTINGS.defaultReminderMinutes,
    timeSegments: sanitizeTimeSegments(r.timeSegments),
  };
}

/** 数组式校验:非数组 → 默认 4 段;空数组 → 保持空(用户主动清空);逐条清理。 */
function sanitizeTimeSegments(raw: unknown): TimeSegment[] {
  if (!Array.isArray(raw)) return defaultTimeSegments();
  if (raw.length === 0) return [];
  return raw.map(sanitizeSegment);
}
