const formats = new Map<string, Intl.DateTimeFormat>();

// See docs/features/home.md#how-it-works
export function civilDayLabel(civil: string, locale: string): string {
  const date = new Date(`${civil}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return civil;
  let format = formats.get(locale);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    formats.set(locale, format);
  }
  return format.format(date).replace(",", "");
}
