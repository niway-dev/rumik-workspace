import { I18nProvider, messages, useDocsReviewWords } from "@rumik/i18n";
import { REVIEW_WORDS } from "@rumik/sync-react";
import { useReviewWords } from "@rumik/sync-react/review-words";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import { installFakeApi } from "@/test/fake-api";

const inEnglish = ({ children }: { children: ReactNode }) => (
  <I18nProvider initialLocale="en" messagesByLocale={messages}>
    {children}
  </I18nProvider>
);

/** Every sentence of a words object, with the placeholders filled by their own names. */
function spoken(words: unknown): unknown {
  if (typeof words === "function") {
    // Real properties: the message formatter reads an object's own keys.
    const names = {
      count: 2,
      next: "next",
      name: "name",
      properties: "properties",
      changes: "changes",
    };
    return (words as (values: object) => string)(names);
  }
  if (typeof words !== "object" || words === null) return words;
  return Object.fromEntries(Object.entries(words).map(([key, value]) => [key, spoken(value)]));
}

describe("the review words", () => {
  it("say in the catalog what sync-react says in English", () => {
    const { result } = renderHook(() => useDocsReviewWords(), { wrapper: inEnglish });

    expect(spoken(result.current)).toEqual(spoken(REVIEW_WORDS));
  });
});

describe("I18nRoot", () => {
  beforeEach(() => void installFakeApi({ settings: { locale: "es" } }));

  it("hands the review screens their words in the app's language", () => {
    const { result } = renderHook(() => useReviewWords(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SettingsProvider initialSettings={{ locale: "es", theme: "system" }}>
          <I18nRoot>{children}</I18nRoot>
        </SettingsProvider>
      ),
    });

    expect(result.current.common.publishedVersion).toBe(
      messages.es.docsReview.common.publishedVersion,
    );
    expect(result.current.common.publishedVersion).not.toBe(REVIEW_WORDS.common.publishedVersion);
  });
});
