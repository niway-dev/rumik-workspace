import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { Button } from "@rumik/web-ui";
import { openExternalUrl } from "@/lib/open-external-url";

const styles = stylex.create({ root: { display: "flex", gap: "4px" } });

/**
 * The way to a page the desktop does not have yet: open it in the browser, or copy its address.
 * Without a web app to go to (`url` is `undefined`) the button is shown and disabled, and the page
 * says why.
 */
export function WebActions({
  url,
  name,
  copy = false,
}: {
  url: string | undefined;
  name: string;
  copy?: boolean;
}) {
  const t = useTranslations("settingsDesktop");
  const [copied, setCopied] = useState(false);
  return (
    <span {...stylex.props(styles.root)}>
      {copy && url !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={copied ? undefined : t("copyNamed", { name })}
          onClick={() =>
            void navigator.clipboard?.writeText(url).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? t("copied") : t("copyLink")}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={url === undefined}
        aria-label={t("openNamed", { name })}
        onClick={() => {
          if (url !== undefined) openExternalUrl(url);
        }}
      >
        {t("open")}
      </Button>
    </span>
  );
}
