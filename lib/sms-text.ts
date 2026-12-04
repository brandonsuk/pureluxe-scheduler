// SMS wording helpers (4 Dec 2026). Twilio bills per segment: 160 plain (GSM-7) characters,
// or 70 once any non-GSM character (emoji, curly quote) appears. These keep customer texts
// to 1 segment where possible without losing anything the customer needs.

export const SMS_SINGLE_SEGMENT = 160;

/** "2026-12-05" -> "Sat 5 Dec". Anything that isn't an ISO date is returned unchanged. */
export function smsDate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  const weekday = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const month = d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  return `${weekday} ${d.getUTCDate()} ${month}`;
}

/** "10:00:00" -> "10:00". */
export function smsTime(time: string): string {
  return time.slice(0, 5);
}

/** First word of a name, letters only ("" if none). */
export function firstName(name: string): string {
  return ((name || "").trim().split(/\s+/)[0] || "").replace(/[^A-Za-z'-]/g, "");
}

/** Swap common non-GSM characters (curly quotes, dashes, ellipsis, nbsp) for plain ones. */
export function toGsm(text: string): string {
  return text
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/[   ]/g, " ");
}

/** First candidate that fits in one segment, else the last (shortest) one. */
export function firstFit(...candidates: string[]): string {
  return candidates.find((c) => toGsm(c).length <= SMS_SINGLE_SEGMENT) ?? candidates[candidates.length - 1];
}
