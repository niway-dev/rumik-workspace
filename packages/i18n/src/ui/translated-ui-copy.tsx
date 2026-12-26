import { type ReactNode, useMemo } from "react";
import { useLocale, useTranslations } from "use-intl";
import { localizeCopy, UI_COPY, UiCopyProvider } from "@rumik/web-ui";

type Loose = {
  (key: string, values: Record<string, string | number>): string;
  raw(key: string): string;
};

/**
 * Gives the shared components their words in the language of the surrounding `I18nProvider`. Both
 * apps mount it once, inside that provider; without it the components stay in English.
 */
export function TranslatedUiCopy({ children }: { children: ReactNode }) {
  const t = useTranslations("ui") as unknown as Loose;
  const locale = useLocale();
  const copy = useMemo(
    () =>
      localizeCopy(UI_COPY, {
        text: (key) => t.raw(key),
        format: (key, values) => t(key, values),
      }),
    [t],
  );
  return (
    <UiCopyProvider copy={copy} locale={locale}>
      {children}
    </UiCopyProvider>
  );
}
