import type { ReactNode } from "react";
import { I18nProvider, messages, useDocsReviewWords, type Locale } from "@rumik/i18n";
import { TranslatedUiCopy } from "@rumik/i18n/ui";
// The subpath, not the barrel: screen tests replace the barrel with their own hooks.
import { ReviewWordsProvider } from "@rumik/sync-react/review-words";
import { useSettings } from "./settings-context";

function TranslatedReviewWords({ children }: { children: ReactNode }) {
  return <ReviewWordsProvider words={useDocsReviewWords()}>{children}</ReviewWordsProvider>;
}

/**
 * `I18nProvider` owns no storage by design — it takes `onLocaleChange` to persist
 * and `subscribeExternal` to react to changes made elsewhere. Here both are wired
 * to the Rust core, which is what keeps the tray menu and the UI in the same
 * language.
 */
export function I18nRoot({ children }: { children: ReactNode }) {
  const { settings, setLocale } = useSettings();

  return (
    <I18nProvider
      initialLocale={settings.locale}
      messagesByLocale={messages}
      onLocaleChange={(locale: Locale) => void setLocale(locale)}
      subscribeExternal={(apply) => window.api.settings.onChanged((next) => apply(next.locale))}
    >
      <TranslatedUiCopy>
        <TranslatedReviewWords>{children}</TranslatedReviewWords>
      </TranslatedUiCopy>
    </I18nProvider>
  );
}
