/**
 * Writes the `ui` block of `messages/en.json` from the English words of the shared components
 * (`packages/web-ui/src/lib/copy`). Run it after changing one, then add the Spanish to `es.json`;
 * the tests fail until both are done.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { toUiMessages, UI_COPY } from "@rumik/web-ui/copy";

const file = new URL("../messages/en.json", import.meta.url);
const catalog = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
catalog.ui = toUiMessages(UI_COPY);
writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
