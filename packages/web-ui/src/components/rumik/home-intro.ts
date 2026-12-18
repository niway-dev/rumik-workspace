/**
 * The pure pieces of Home's greeting, shared by the apps so the web and the desktop agree on when
 * it is morning and on how a name is cut. Each app words the result in its own language.
 */

export type GreetingPeriod = "morning" | "afternoon" | "evening";

/** Morning before noon, afternoon before 18:00, evening after, in the member's time zone. */
export function greetingPeriod(nowMs: number, zone: string): GreetingPeriod {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(
      new Date(nowMs),
    ),
  );
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

/** "Wednesday 16 December" in the member's zone; `locale` picks the language (default English). */
export function longDateLabel(nowMs: number, zone: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: zone,
  })
    .format(new Date(nowMs))
    .replace(",", "");
}

/** `", Cris"` for "Cris Sot", and nothing when the member has no name yet. */
export function firstNameSuffix(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  return first === "" ? "" : `, ${first}`;
}
