export interface DiscoveredCalendar {
  name: string;
  url: string;
  color?: string;
}

/** "#RRGGBB" or "#RRGGBBAA" (any case) -> "#rrggbb"; anything else -> undefined. */
export function normalizeCalendarColor(raw: string): string | undefined {
  const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(raw.trim());
  return m ? `#${m[1].toLowerCase()}` : undefined;
}

/**
 * Parse a calendar-home PROPFIND (Depth: 1) multistatus into selectable calendars.
 * Keeps only writable VEVENT calendars: the home collection itself, schedule
 * inbox/outbox, read-only subscriptions and reminder lists are skipped —
 * iCloud reports VTODO reminder lists as calendar collections too.
 */
export function parseCalendarList(xml: string, homeUrl: string): DiscoveredCalendar[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const out: DiscoveredCalendar[] = [];
  const all = doc.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName !== "response") continue;
    const inner = all[i].getElementsByTagName("*");
    let href = "";
    let displayName = "";
    let color: string | undefined;
    const types = new Set<string>();
    const comps = new Set<string>();
    for (let j = 0; j < inner.length; j++) {
      const el = inner[j];
      if (el.localName === "href" && !href) href = (el.textContent || "").trim();
      else if (el.localName === "displayname" && !displayName) displayName = (el.textContent || "").trim();
      else if (el.localName === "calendar-color" && color === undefined) color = normalizeCalendarColor(el.textContent || "");
      else if (el.localName === "resourcetype") {
        const kinds = el.getElementsByTagName("*");
        for (let k = 0; k < kinds.length; k++) types.add(kinds[k].localName || "");
      } else if (el.localName === "supported-calendar-component-set") {
        const kinds = el.getElementsByTagName("*");
        for (let k = 0; k < kinds.length; k++) comps.add(kinds[k].getAttribute("name") || "");
      }
    }
    if (!href) continue;
    if (!types.has("calendar")) continue;
    if (types.has("subscribed") || types.has("schedule-inbox") || types.has("schedule-outbox")) continue;
    // No component set advertised means "all components" per RFC 4791.
    if (comps.size && !comps.has("VEVENT")) continue;
    const url = new URL(href, homeUrl).toString();
    out.push(color ? { name: displayName || lastSegment(url), url, color } : { name: displayName || lastSegment(url), url });
  }
  return out;
}

function lastSegment(url: string): string {
  const parts = url.split("/").filter(Boolean);
  return decodeURIComponent(parts[parts.length - 1] ?? url);
}
