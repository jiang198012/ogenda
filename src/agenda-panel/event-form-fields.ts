import { AgendaEvent, parseReminderMinutes } from "../core/event";
import { getLanguage, t } from "../i18n";
import { buildRrule, RrulePreset } from "./recurrence";
import { CalendarCategory, calendarForCategory, sameCategory } from "../settings/calendars";
import { calendarOf } from "../sync/calendar-scope";
import { MovePolicy, hasParticipants } from "../sync/move-policy";
import { displayCategory } from "./display-category";
import { categoryColorFor } from "./colors";

export interface RawFormFields {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  organizer: string;
  attendees: string;
  status: string;
  rsvp: string;
  category: string;
  description: string;
  /** 提醒提前量,多个值用逗号分隔(如 30分钟, 1天);空字符串 = 不提醒。 */
  reminder: string;
  /** 重复下拉值:none/daily/weekdays/weekly/monthly/yearly/custom。 */
  rrulePreset: string;
  /** 自定义 RRULE 原文(仅 preset=custom 时使用)。 */
  rruleRaw: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/** Normalize a lowercase "t" date/time separator (a legacy typo) to uppercase "T". */
function normSep(s: string): string {
  return s.replace(/^(\d{4}-\d{2}-\d{2})[tT]/, "$1T");
}

/** Parse an ISO date or datetime string as LOCAL time (no timezone shift). */
function parseLocal(s: string): Date | null {
  const m = normSep(s.trim());
  if (!m) return null;
  const [datePart, timePart] = m.split("T");
  const [y, mo, d] = datePart.split("-").map(Number);
  if (!y || !mo || !d) return null;
  const [hh = 0, mi = 0, ss = 0] = timePart ? timePart.split(":").map(Number) : [];
  return new Date(y, mo - 1, d, hh, mi, ss);
}

function fmtLocal(d: Date, dateOnly: boolean): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return dateOnly ? date : `${date}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** ISO (date or datetime) → 24-hour clock time "HH:MM"; date-only → "". */
export function isoToTimeValue(iso: string): string {
  const s = normSep(iso.trim());
  return s.includes("T") ? s.slice(11, 16) : "";
}

/**
 * Live-format a clock-time field as the user types, always 24-hour.
 * Pure digits get a ":" inserted after the second digit once enough are entered;
 * a leading ":" (or an existing one) is left alone so "14:23" and "14:02" stay
 * exactly as typed. Three digits whose first two are out of hour range read as
 * "h:mm" — e.g. "900" → "9:00", not the invalid "90:0".
 */
export function formatTimeTyping(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.includes(":")) return s.replace(/[^0-9:]/g, "").slice(0, 5);
  const d = s.replace(/\D/g, "").slice(0, 4);
  if (d.length <= 2) return d;
  if (d.length === 3 && Number(d.slice(0, 2)) > 23) {
    return `${d.slice(0, 1)}:${d.slice(1)}`;
  }
  return `${d.slice(0, 2)}:${d.slice(2)}`;
}

/** Finalize a clock-time field to "HH:MM" (24-hour) on blur; "" when empty. */
export function normalizeTimeInput(raw: string): string {
  const f = formatTimeTyping(raw.trim());
  if (!f) return "";
  const [hPart, mPart] = f.split(":");
  if (!hPart) return "";
  const h = hPart.length === 1 ? `0${hPart}` : hPart;
  const m = mPart ? (mPart.length === 1 ? `${mPart}0` : mPart) : "";
  return m ? `${h}:${m}` : `${h}:00`;
}

/** True for a "HH:MM" clock time in range 00:00–23:59; "" (optional field) is allowed. */
export function isValidTimeValue(v: string): boolean {
  if (!v.trim()) return true;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v.trim());
}

/** <input type="date"> value + 24-hour "HH:MM" → ISO datetime; "" when either is missing or the time is out of range. */
export function combineDateAndTime(date: string, time: string): string {
  const d = isoToDateValue(date);
  if (!d) return "";
  const t = normalizeTimeInput(time);
  if (!t || !isValidTimeValue(t)) return "";
  return `${d}T${t}:00`;
}

/** A "YYYY-MM-DDTHH:MM" (or "HH:MM:SS") string → ISO datetime with seconds. */
export function datetimeLocalValueToIso(v: string): string {
  const s = normSep(v.trim());
  if (!s) return "";
  if (!s.includes("T")) return `${s.slice(0, 10)}T00:00:00`;
  return `${s.slice(0, 16)}:00`;
}

/** ISO (date or datetime) → <input type="date"> value "YYYY-MM-DD". */
export function isoToDateValue(iso: string): string {
  return normalizeDateInput(normSep(iso.trim()).slice(0, 10));
}

/** <input type="date"> value → date-only ISO. */
export function dateValueToIso(v: string): string {
  return normalizeDateInput(v);
}

/**
 * Normalize the single-value date field used by the event form.
 * Native date controls expose locale-specific segments to automation and
 * assistive technology, so the text entry deliberately accepts only the
 * unambiguous ISO spelling and rejects impossible calendar dates.
 */
export function normalizeDateInput(raw: string): string {
  const value = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) return "";
  return value;
}

/**
 * Put a clock time back onto a date-only value, taking it from `previous` when
 * that still carries one and using `fallbackTime` ("HH:MM:SS") otherwise.
 *
 * Leaving all-day mode needs this: the date input can only hand back a bare
 * date, so the time the user typed before switching would be lost.
 */
export function withTimeFrom(dateIso: string, previous: string, fallbackTime: string): string {
  const date = isoToDateValue(dateIso);
  if (!date) return "";
  const p = normSep(previous.trim());
  const time = p.includes("T") ? p.slice(11, 19) : fallbackTime;
  return `${date}T${time.length === 5 ? `${time}:00` : time}`;
}

/** Seed value for a new event's start field, honoring the all-day default. */
export function initialStart(prefill: string, allDay: boolean): string {
  const p = normSep(prefill.trim());
  if (p === "") return "";
  if (allDay) return isoToDateValue(p);
  if (p.includes("T")) return datetimeLocalValueToIso(p);
  return `${isoToDateValue(p)}T09:00:00`;
}

/** Move end to preserve (end − start) when start changes. Empty/invalid end → returned unchanged. */
export function shiftEndWithStart(oldStart: string, oldEnd: string, newStart: string): string {
  if (!oldEnd.trim()) return oldEnd;
  const os = parseLocal(oldStart), oe = parseLocal(oldEnd), ns = parseLocal(newStart);
  if (!os || !oe || !ns) return oldEnd;
  const ne = new Date(ns.getTime() + (oe.getTime() - os.getTime()));
  return fmtLocal(ne, !normSep(oldEnd.trim()).includes("T"));
}

/** Default end for a NEW event: timed → start + 1h; all-day or empty → "". */
export function defaultEndFor(start: string, allDay: boolean): string {
  if (allDay || !start.trim()) return "";
  const s = parseLocal(start);
  if (!s) return "";
  return fmtLocal(new Date(s.getTime() + 3600_000), false);
}

export const RSVP_OPTIONS: { value: string; labelKey: string }[] = [
  { value: "NEEDS-ACTION", labelKey: "rsvp.needsAction" },
  { value: "ACCEPTED", labelKey: "rsvp.accepted" },
  { value: "DECLINED", labelKey: "rsvp.declined" },
  { value: "TENTATIVE", labelKey: "rsvp.tentative" },
];

/** 提醒输入的常用选项:"" = 不提醒;否则为提前分钟数(展示时会带单位)。 */
export const REMINDER_OPTIONS: { value: string; labelKey: string }[] = [
  { value: "", labelKey: "reminder.none" },
  { value: "0", labelKey: "reminder.atStart" },
  { value: "5", labelKey: "reminder.min5" },
  { value: "10", labelKey: "reminder.min10" },
  { value: "15", labelKey: "reminder.min15" },
  { value: "30", labelKey: "reminder.min30" },
  { value: "60", labelKey: "reminder.hour1" },
  { value: "1440", labelKey: "reminder.day1" },
];

/** True when the comma-separated reminder input contains valid minute/unit values. */
export function isValidReminderInput(raw: string): boolean {
  return raw.trim() === "" || parseReminderMinutes(raw) !== undefined;
}

/** Split the form's comma-separated reminder text into independently editable rows. */
export function splitReminderInput(raw: string): string[] {
  return raw.split(",").map((part) => part.trim()).filter(Boolean);
}

/** Join reminder rows back into the storage-facing comma-separated form value. */
export function joinReminderInputs(parts: readonly string[]): string {
  return parts.map((part) => part.trim()).filter(Boolean).join(", ");
}

/** Minutes → a compact, editable value such as "5分钟", "1小时" or "1天". */
export function formatReminderInput(minutes: number): string {
  const value = Math.round(minutes);
  if (!Number.isFinite(value)) return "";
  if (value === 0) return t("reminder.input.minutes", { n: 0 });
  if (value % 1440 === 0) return t("reminder.input.days", { n: value / 1440 });
  if (value % 60 === 0) return t("reminder.input.hours", { n: value / 60 });
  return t("reminder.input.minutes", { n: value });
}

/** 提醒分钟数 → 展示文案(如 90 → "提前 1.5 小时")。 */
export function reminderLabel(minutes: number): string {
  if (minutes === 0) return t("reminder.atStart");
  if (minutes % 1440 === 0) return t("reminder.days", { n: minutes / 1440 });
  if (minutes % 60 === 0) return t("reminder.hours", { n: minutes / 60 });
  if (minutes > 60) return t("reminder.hoursMinutes", { h: Math.floor(minutes / 60), m: minutes % 60 });
  return t("reminder.minutes", { n: minutes });
}

const CATEGORY_KEYS = ["work", "personal", "study", "meeting", "travel", "health"] as const;

/** Predefined category values, resolved to the current UI language. */
export function getPredefinedCategories(): { value: string; label: string }[] {
  return CATEGORY_KEYS.map((k) => ({ value: t(`category.${k}`), label: t(`category.${k}`) }));
}

/** Default category for new events, in the current UI language. */
export function getDefaultCategory(): string {
  return t("category.work");
}

export function validateEventForm(fields: {
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  reminder?: string;
}): ValidationResult {
  const errors: string[] = [];
  if (!fields.title.trim()) errors.push(t("validate.titleRequired"));
  if (!fields.start.trim()) errors.push(t("validate.startRequired"));
  if (fields.allDay && fields.end && fields.end.trim()) {
    const s = isoToDateValue(fields.start);
    const e = isoToDateValue(fields.end);
    if (e < s) errors.push(t("validate.allDayEnd"));
  }
  if (!fields.allDay && fields.end && fields.end.trim()) {
    const s = normSep(fields.start.trim());
    const e = normSep(fields.end.trim());
    if (e <= s) errors.push(t("validate.timedEnd"));
  }
  if (fields.reminder !== undefined && !isValidReminderInput(fields.reminder)) {
    errors.push(t("validate.reminderInvalid"));
  }
  return { valid: errors.length === 0, errors };
}

function splitList(s: string): string[] | undefined {
  const parts = s.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts : undefined;
}

export interface CategoryChip {
  value: string;
  color: string;
  calendarUrl?: string;
  disabled: boolean;
}
export interface CategoryOutcome { category: string | undefined; targetCalendar: string | undefined }

/** 预设分类按顺序列出,与日历分类相同的预设换成该日历的按钮;再按日历顺序补上剩下的日历分类。 */
export function categoryChips(predefined: string[], cals: CalendarCategory[], lockedHref: string | undefined): CategoryChip[] {
  const used = new Set<string>();
  const chips: CategoryChip[] = [];
  const add = (value: string, cal?: CalendarCategory) => {
    chips.push({
      value,
      color: cal?.color ?? categoryColorFor(value),
      calendarUrl: cal?.url,
      disabled: !!cal && !!lockedHref && calendarOf(lockedHref, [cal.url]) === undefined,
    });
  };
  for (const p of predefined) {
    const cal = calendarForCategory(p, cals);
    if (!cal) add(p);
    else if (!used.has(cal.url)) {
      used.add(cal.url);
      add(cal.category, cal);
    }
  }
  for (const cal of cals) {
    if (used.has(cal.url) || !cal.category.trim()) continue;
    used.add(cal.url);
    add(cal.category, cal);
  }
  return chips;
}

/** 已有事件:显示分类(没有则空);新事件:默认分类。 */
export function initialCategory(existing: AgendaEvent | null, defaultCategory: string, cals: CalendarCategory[]): string {
  return existing ? displayCategory(existing, cals) ?? "" : defaultCategory;
}

/** 有 href、带参与者、且策略不允许移动时返回 existing.href。 */
export function lockedHrefFor(existing: AgendaEvent | null, policy: MovePolicy): string | undefined {
  if (!existing?.href || policy.attendeeMoveAllowed || !hasParticipants(existing)) return undefined;
  return existing.href;
}

/** 有 href、但所在日历不在已勾选列表里时返回 existing.href:服务器那份拉不到,换日历不会生效。 */
export function uncheckedHrefFor(existing: AgendaEvent | null, checkedUrls: string[]): string | undefined {
  if (!existing?.href || calendarOf(existing.href, checkedUrls) !== undefined) return undefined;
  return existing.href;
}

export function resolveCategoryField(
  typed: string,
  initial: string,
  existing: Pick<AgendaEvent, "category" | "targetCalendar" | "href"> | null,
  cals: CalendarCategory[],
  lockedHref: string | undefined,
  touched = false,
): CategoryOutcome {
  if (existing && !touched && typed.trim() === initial.trim()) {
    return { category: existing.category, targetCalendar: existing.targetCalendar };
  }
  const cal = calendarForCategory(typed, cals);
  if (cal && (!lockedHref || calendarOf(lockedHref, [cal.url]) !== undefined)) {
    const inCal = !!existing?.href && calendarOf(existing.href, [cal.url]) !== undefined;
    return { category: undefined, targetCalendar: inCal ? undefined : cal.url };
  }
  return { category: typed.trim() || undefined, targetCalendar: undefined };
}

export function buildEventFromFields(
  fields: RawFormFields,
  existing: AgendaEvent | null,
  generateUid: () => string,
  outcome?: CategoryOutcome,
): AgendaEvent {
  const category = outcome ? outcome.category : fields.category.trim() || undefined;
  const reminders = parseReminderMinutes(fields.reminder);
  return {
    uid: existing?.uid ?? generateUid(),
    title: fields.title.trim(),
    start: fields.start.trim(),
    end: fields.end.trim() || undefined,
    allDay: fields.allDay,
    location: fields.location.trim() || undefined,
    organizer: fields.organizer.trim() || undefined,
    attendees: splitList(fields.attendees),
    status: fields.status || undefined,
    rsvp: fields.rsvp.trim() || undefined,
    category,
    description: fields.description.trim() || undefined,
    ...(reminders ? { reminders, reminder: reminders[0] } : {}),
    rrule: buildRruleForFields(fields),
    origin: existing?.origin ?? "local",
    href: existing?.href,
    etag: existing?.etag,
    baseHash: existing?.baseHash,
    targetCalendar: outcome ? outcome.targetCalendar : existing?.targetCalendar,
    exdates: existing?.exdates,
    tz: existing?.tz,
    url: existing?.url,
    busy: existing?.busy,
    source: existing?.source,
    protocol: existing?.protocol,
    serverDeleted: existing?.serverDeleted,
    seq: existing?.seq,
    lastSynced: existing?.lastSynced,
  };
}

/**
 * 从表单字段合成 RRULE:
 * - none → 不重复(undefined)
 * - weekly → 按 start 的星期几补 BYDAY
 * - custom → 原样使用(调用方已校验)
 * 返回 undefined 表示清除重复。
 */
function buildRruleForFields(fields: RawFormFields): string | undefined {
  return buildRrule(fields.rrulePreset as RrulePreset, fields.start, fields.rruleRaw);
}

/** Enter saves the form — except during IME composition, inside the multi-line textarea, or when save is disabled. */
export function shouldSaveOnEnter(
  key: string,
  isComposing: boolean,
  targetIsTextarea: boolean,
  saveDisabled: boolean,
): boolean {
  return key === "Enter" && !isComposing && !targetIsTextarea && !saveDisabled;
}
