/** `Dec 19, 01:10`: the date the untitled note placeholder and row fallback carry. */
export function formatNoteDate(at: number): string {
  const date = new Date(at);
  const month = date.toLocaleString("en-US", { month: "short" });
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${month} ${date.getDate()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
