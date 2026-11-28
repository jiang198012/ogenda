import { OgendaSettings, SyncedCalendar } from "../settings/settings";

export type SyncResolution =
  | { provider: "none" }
  | { provider: "incomplete"; which: "icloud" | "caldav" | "ics" }
  | { provider: "icloud" | "caldav"; user: string; pass: string; calendars: SyncedCalendar[]; defaultUrl: string }
  | { provider: "ics"; url: string };

type SyncSettings = Pick<
  OgendaSettings,
  | "syncProvider"
  | "icloudUser"
  | "icloudAppPassword"
  | "icloudCalUrl"
  | "icloudCalendars"
  | "icloudDefaultCalendarUrl"
  | "caldavUrl"
  | "caldavUser"
  | "caldavPass"
  | "icsUrl"
>;

export function resolveSyncProvider(s: SyncSettings): SyncResolution {
  switch (s.syncProvider) {
    case "icloud":
      if (s.icloudUser && s.icloudAppPassword && s.icloudCalendars.length > 0 && s.icloudDefaultCalendarUrl) {
        return {
          provider: "icloud",
          user: s.icloudUser,
          pass: s.icloudAppPassword,
          // 快照:同步进行中用户在设置页勾选/取消,不能改到本轮正在遍历的列表。
          calendars: s.icloudCalendars.map((c) => ({ ...c })),
          defaultUrl: s.icloudDefaultCalendarUrl,
        };
      }
      return { provider: "incomplete", which: "icloud" };
    case "caldav":
      if (s.caldavUrl && s.caldavUser && s.caldavPass) {
        return { provider: "caldav", user: s.caldavUser, pass: s.caldavPass, calendars: [{ url: s.caldavUrl, name: "", category: "" }], defaultUrl: s.caldavUrl };
      }
      return { provider: "incomplete", which: "caldav" };
    case "ics":
      if (s.icsUrl) return { provider: "ics", url: s.icsUrl };
      return { provider: "incomplete", which: "ics" };
    default:
      return { provider: "none" };
  }
}
