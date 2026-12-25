import * as stylex from "@stylexjs/stylex";
import { useMemo } from "react";
import { fieldText, typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "../../ui/combobox";

import {
  listTimeZoneGroups,
  matchesTimeZoneGroup,
  timeZoneGroupDisplay,
  type TimeZoneGroup,
} from "./derive";

const CITIES_SHOWN = 3;

const controlStyles = stylex.create({
  input: {
    borderRadius: radii.control,
    fontFamily: v5.fontMono,
    fontSize: { default: typeScale.label, "@media (pointer: coarse)": fieldText.touch },
    height: "36px",
  },
  mono: {
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
  },
});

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
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  device: {
    borderColor: v5.line,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink3,
    flexShrink: 0,
    fontSize: typeScale.small,
    lineHeight: 1.5,
    paddingInline: "6px",
  },
  meta: {
    color: v5.ink3,
    fontSize: typeScale.small,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  sectionLabel: {
    fontSize: typeScale.caption,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
});

/** One offset header and the rows that share it, in the order the rows are listed. */
type OffsetSection = {
  value: string;
  label: string;
  items: string[];
};

function sectionsOf(rows: TimeZoneGroup[]): OffsetSection[] {
  const sections: OffsetSection[] = [];
  for (const row of rows) {
    const last = sections.at(-1);
    if (last?.value === String(row.offsetMinutes)) {
      last.items.push(row.value);
    } else {
      sections.push({
        value: String(row.offsetMinutes),
        label: row.offsetLabel,
        items: [row.value],
      });
    }
  }
  return sections;
}

/** `New York, Detroit, Toronto +12 · United States, Canada`, the muted line under a row's name. */
function metaOf(row: TimeZoneGroup): string {
  const shown = row.cities.slice(0, CITIES_SHOWN).join(", ");
  const more = row.cities.length > CITIES_SHOWN ? ` +${row.cities.length - CITIES_SHOWN}` : "";
  const places = `${shown}${more}`;
  return row.countries.length > 0 ? `${places} · ${row.countries.join(", ")}` : places;
}

export type TimeZoneFieldCopy = {
  search: string;
  none: string;
  list: string;
  yourDevice: string;
};

export const DEFAULT_TIME_ZONE_FIELD_COPY: TimeZoneFieldCopy = {
  search: "Search a city, zone or offset",
  none: "No time zone matches.",
  list: "Time zones",
  yourDevice: "Your device",
};

export type TimeZoneFieldProps = {
  id: string;
  value: string;
  /** The device's own zone, listed first-class and marked "Your device". */
  deviceZone: string;
  onValueChange: (zone: string) => void;
  copy?: Partial<TimeZoneFieldCopy>;
};

/**
 * Searchable time zone picker. Rows are zones that share an offset and a generic name, grouped
 * under their GMT offset. The closed field shows `Eastern Time · GMT-5`; typing filters by generic
 * name, offset, city, country or zone id.
 */
export function TimeZoneField({
  id,
  value,
  deviceZone,
  onValueChange,
  copy: given,
}: TimeZoneFieldProps) {
  const copy = { ...DEFAULT_TIME_ZONE_FIELD_COPY, ...given };
  const rows = useMemo(() => listTimeZoneGroups(deviceZone), [deviceZone]);
  const rowByValue = useMemo(() => new Map(rows.map((row) => [row.value, row])), [rows]);
  const sections = useMemo(() => sectionsOf(rows), [rows]);

  return (
    <Combobox
      items={sections}
      value={value}
      onValueChange={(zone) => {
        if (zone) onValueChange(zone);
      }}
      filter={(zone, query) => {
        const row = rowByValue.get(zone);
        return row !== undefined && matchesTimeZoneGroup(row, query);
      }}
      itemToStringLabel={(zone) => {
        const row = rowByValue.get(zone);
        return row ? timeZoneGroupDisplay(row) : zone;
      }}
    >
      <ComboboxInput id={id} placeholder={copy.search} style={controlStyles.input} />
      <ComboboxContent>
        <ComboboxEmpty>{copy.none}</ComboboxEmpty>
        <ComboboxList aria-label={copy.list}>
          {(section: OffsetSection) => (
            <ComboboxGroup key={section.value} items={section.items}>
              <ComboboxGroupLabel>
                <span {...stylex.props(styles.sectionLabel, controlStyles.mono)}>
                  {section.label}
                </span>
              </ComboboxGroupLabel>
              <ComboboxCollection>
                {(zone: string) => {
                  const row = rowByValue.get(zone);
                  if (!row) return null;
                  return (
                    <ComboboxItem key={zone} value={zone}>
                      <span {...stylex.props(styles.text)}>
                        <span {...stylex.props(styles.headline)}>
                          <span {...stylex.props(styles.name)}>
                            {row.longName || row.cities[0]}
                          </span>
                          {row.zones.includes(deviceZone) && (
                            <span {...stylex.props(styles.device)}>{copy.yourDevice}</span>
                          )}
                        </span>
                        <span {...stylex.props(styles.meta)}>{metaOf(row)}</span>
                      </span>
                    </ComboboxItem>
                  );
                }}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
