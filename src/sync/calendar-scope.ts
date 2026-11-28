/** Normalize a calendar URL for comparison only (keep the original for requests). */
export function normalizeCalendarUrl(url: string): string {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
  }
  const path = parsed.pathname
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join("/");
  const normalized = `${parsed.protocol}//${parsed.host.toLowerCase()}${path}`;
  return normalized.endsWith("/") ? normalized : `${normalized}/`;
}

/** Return the entry of `calendarUrls` (original string) that contains `href`, longest match wins. */
export function calendarOf(href: string, calendarUrls: string[]): string | undefined {
  if (!href) return undefined;
  const target = normalizeCalendarUrl(href);
  let best: string | undefined;
  let bestLen = -1;
  for (const cal of calendarUrls) {
    const norm = normalizeCalendarUrl(cal);
    if (target.startsWith(norm) && norm.length > bestLen) {
      best = cal;
      bestLen = norm.length;
    }
  }
  return best;
}
