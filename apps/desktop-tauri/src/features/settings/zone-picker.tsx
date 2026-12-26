import * as stylex from "@stylexjs/stylex";
import { useMemo } from "react";
import { useTranslations } from "@rumik/i18n";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  listTimeZones,
} from "@rumik/web-ui";

const WORKSPACE = "@workspace";
const DEVICE = "@device";

const styles = stylex.create({ root: { width: "340px", maxWidth: "100%" } });

/**
 * The member's own time zone. The first two choices are "follow the workspace" (nothing stored) and
 * "this device's zone"; the rest are the zones themselves, searchable by name.
 */
export function ZonePicker({
  value,
  workspaceZone,
  deviceZone,
  onChange,
}: {
  /** The stored zone; `undefined` follows the workspace. */
  value: string | undefined;
  workspaceZone: string;
  deviceZone: string;
  onChange(zone: string | null): void;
}) {
  const t = useTranslations("settingsDesktop");
  const zones = useMemo(() => listTimeZones(deviceZone), [deviceZone]);
  const items = useMemo(() => [WORKSPACE, DEVICE, ...zones], [zones]);
  const labelOf = (item: string) =>
    item === WORKSPACE
      ? t("workspaceZone", { zone: workspaceZone })
      : item === DEVICE
        ? t("deviceZone", { zone: deviceZone })
        : item;
  return (
    <div {...stylex.props(styles.root)}>
      <Combobox
        items={items}
        value={value ?? WORKSPACE}
        itemToStringLabel={labelOf}
        filter={(item, query) => {
          const needle = query.trim().toLowerCase().replaceAll(" ", "_");
          return (
            labelOf(item).toLowerCase().includes(query.trim().toLowerCase()) ||
            item.toLowerCase().includes(needle)
          );
        }}
        onValueChange={(item) => {
          if (typeof item !== "string") return;
          onChange(item === WORKSPACE ? null : item === DEVICE ? deviceZone : item);
        }}
      >
        <ComboboxInput
          aria-label={t("zoneLabel")}
          placeholder={t("searchZone")}
          showTrigger={false}
        >
          <ComboboxTrigger aria-label={t("showOptions")} />
        </ComboboxInput>
        <ComboboxContent>
          <ComboboxEmpty>{t("noZone")}</ComboboxEmpty>
          <ComboboxList aria-label={t("zoneOptions")}>
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {labelOf(item)}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
