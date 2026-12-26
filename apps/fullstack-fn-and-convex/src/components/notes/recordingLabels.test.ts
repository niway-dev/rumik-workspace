import { I18nProvider, messages, type Locale } from "@rumik/i18n";
import { useRecordingLabels } from "@rumik/i18n/ui";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

type Labels = ReturnType<typeof useRecordingLabels>;

// The web and the desktop read the recording words through this one adapter.
const labelsIn = (locale: Locale): Labels => {
  let labels: Labels | undefined;
  const Probe = () => {
    labels = useRecordingLabels();
    return null;
  };
  renderToString(
    createElement(I18nProvider, {
      messagesByLocale: messages,
      initialLocale: locale,
      children: createElement(Probe),
    }),
  );
  return labels!;
};

describe("recordingLabels", () => {
  it.each(["en", "es"] as const)("finds every word of the recording block in %s", (locale) => {
    const labels = labelsIn(locale);
    const words = Object.values(labels).map((word) =>
      typeof word === "function" ? word(2 as never) : word,
    );
    // A missing message renders as its key, so a key in the output is a hole in the catalog.
    expect(words.filter((word) => /^(notes|recorder)\./.test(word))).toEqual([]);
    expect(words.length).toBeGreaterThan(50);
  });
});
