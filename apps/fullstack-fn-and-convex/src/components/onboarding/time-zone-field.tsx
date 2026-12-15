import * as stylex from "@stylexjs/stylex";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@rumik/web-ui";
import { useMemo } from "react";

import { controlStyles } from "@/components/auth-shell";

import { listTimeZoneOptions, matchesTimeZone, timeZoneDisplay } from "./derive";

const styles = stylex.create({
  text: {
    display: "flex",
    flex: 1,
    flexDirection: "column",
    minWidth: 0,
  },
  headline: {
    alignItems: "center",
    display: "flex",
    gap: "0.5rem",
    minWidth: 0,
  },
  city: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  device: {
    borderColor: "var(--border)",
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: "var(--muted-foreground)",
    flexShrink: 0,
    fontSize: "11px",
    lineHeight: 1.5,
    paddingInline: "6px",
  },
  meta: {
    color: "var(--muted-foreground)",
    fontSize: "12px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  offset: {
    color: "var(--muted-foreground)",
    flexShrink: 0,
  },
});

export type TimeZoneFieldProps = {
  id: string;
  value: string;
  /** The browser's own zone, listed first-class and marked "Your device". */
  deviceZone: string;
  onValueChange: (zone: string) => void;
};

/**
 * Searchable time zone picker. The closed field shows `Lima · GMT-5`; typing filters by city, zone
 * id, generic name or offset, and the list stays sorted by offset.
 */
export function TimeZoneField({ id, value, deviceZone, onValueChange }: TimeZoneFieldProps) {
  const options = useMemo(() => listTimeZoneOptions(deviceZone), [deviceZone]);
  const byValue = useMemo(
    () => new Map(options.map((option) => [option.value, option])),
    [options],
  );
  const zones = useMemo(() => options.map((option) => option.value), [options]);

  return (
    <Combobox
      items={zones}
      value={value}
      onValueChange={(zone) => {
        if (zone) onValueChange(zone);
      }}
      filter={(zone, query) => {
        const option = byValue.get(zone);
        return option !== undefined && matchesTimeZone(option, query);
      }}
      itemToStringLabel={(zone) => {
        const option = byValue.get(zone);
        return option ? timeZoneDisplay(option) : zone;
      }}
    >
      <ComboboxInput
        id={id}
        placeholder="Search a city or zone"
        style={[controlStyles.input, controlStyles.mono]}
      />
      <ComboboxContent>
        <ComboboxEmpty>No time zone matches.</ComboboxEmpty>
        <ComboboxList>
          <ComboboxCollection>
            {(zone: string) => {
              const option = byValue.get(zone);
              if (!option) return null;
              return (
                <ComboboxItem key={zone} value={zone}>
                  <span {...stylex.props(styles.text)}>
                    <span {...stylex.props(styles.headline)}>
                      <span {...stylex.props(styles.city)}>{option.city}</span>
                      {zone === deviceZone && (
                        <span {...stylex.props(styles.device)}>Your device</span>
                      )}
                    </span>
                    {(option.longName || option.region) && (
                      <span {...stylex.props(styles.meta)}>
                        {[option.longName, option.region].filter(Boolean).join(" · ")}
                      </span>
                    )}
                  </span>
                  <span {...stylex.props(styles.offset, controlStyles.mono)}>
                    {option.offsetLabel}
                  </span>
                </ComboboxItem>
              );
            }}
          </ComboboxCollection>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
