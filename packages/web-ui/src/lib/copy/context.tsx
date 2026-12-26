import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";
import type { Localized } from "./messages";
import { UI_COPY } from "./ui-copy";

export type UiCopy = Localized<typeof UI_COPY>;

type UiCopyValue = {
  copy: UiCopy;
  /**
   * The language for dates and numbers, or `undefined` in English: each format keeps the English
   * locale it was written with.
   */
  locale: string | undefined;
};

// Outside a provider every component reads the English defaults, so a screen works without one.
const UiCopyContext = createContext<UiCopyValue>({ copy: UI_COPY, locale: undefined });

export function UiCopyProvider({
  copy,
  locale,
  children,
}: {
  copy: UiCopy;
  locale: string;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ copy, locale: locale === "en" ? undefined : locale }),
    [copy, locale],
  );
  return <UiCopyContext.Provider value={value}>{children}</UiCopyContext.Provider>;
}

/** The shared components' words in the app's language. The object is stable per language. */
export function useUiCopy(): UiCopy {
  return useContext(UiCopyContext).copy;
}

/** The locale to format dates with, when it is not English. */
export function useUiLocale(): string | undefined {
  return useContext(UiCopyContext).locale;
}

/**
 * The age formatter a list takes, in the app's language: `format` is `formatAgo` of
 * `@rumik/sync-react`, which this package does not import.
 */
export function useLocalizedAgo(
  format: (at: number, now: number, words: UiCopy["home"]["ago"], locale?: string) => string,
): (at: number, now: number) => string {
  const { copy, locale } = useContext(UiCopyContext);
  return useCallback(
    (at: number, now: number) => format(at, now, copy.home.ago, locale),
    [format, copy, locale],
  );
}
