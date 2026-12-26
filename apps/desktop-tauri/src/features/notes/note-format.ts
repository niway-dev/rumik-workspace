/** `Dec 19, 01:10`: the date the untitled note placeholder and row fallback carry. */
export function formatNoteDate(at: number, locale = "en"): string {
  const date = new Date(at);
  const english = locale === "en";
  const month = date.toLocaleString(english ? "en-US" : locale, { month: "short" });
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = english ? `${month} ${date.getDate()}` : `${date.getDate()} ${month}`;
  return `${day}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
