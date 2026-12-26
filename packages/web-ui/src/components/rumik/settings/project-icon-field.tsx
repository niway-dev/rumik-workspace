/** A project's icon: every one it may have, drawn in the color it will be shown in. */
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { PROJECT_ICON_IDS, type ProjectIconId } from "@rumik/domain/constants";
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Field, FieldTitle } from "../../ui/field";
import { ProjectGlyph } from "../project-glyph";

const styles = stylex.create({
  icons: { display: "flex", flexWrap: "wrap", gap: "6px" },
  icon: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: radii.control,
    borderWidth: 0,
    cursor: "pointer",
    display: "flex",
    height: "30px",
    justifyContent: "center",
    outlineColor: { ":focus-visible": v5.ink, default: v5.ink2 },
    outlineOffset: "-1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    padding: 0,
    width: "30px",
  },
  chosen: { outlineStyle: "solid" },
});

export type ProjectIconCopy = { icon: string; icons: Record<ProjectIconId, string> };

export const DEFAULT_PROJECT_ICON_COPY: ProjectIconCopy = {
  icon: "Icon",
  icons: {
    cube: "Cube",
    rocket: "Rocket",
    book: "Book",
    lightbulb: "Light bulb",
    code: "Code",
    terminal: "Terminal",
    database: "Database",
    bot: "Robot",
    globe: "Globe",
    phone: "Phone",
    chat: "Chat",
    radar: "Radar",
    shield: "Shield",
    zap: "Lightning",
    star: "Star",
    heart: "Heart",
    cart: "Shopping cart",
    card: "Credit card",
    dumbbell: "Dumbbell",
    plane: "Plane",
    palette: "Palette",
    camera: "Camera",
    music: "Music",
    gamepad: "Gamepad",
  },
};

export function ProjectIconField({
  value,
  color,
  onChange,
  copy = DEFAULT_PROJECT_ICON_COPY,
}: {
  value: ProjectIconId;
  /** Absent while the typed color is not one yet. */
  color?: string;
  onChange(value: ProjectIconId): void;
  copy?: ProjectIconCopy;
}) {
  return (
    <Field>
      <FieldTitle>{copy.icon}</FieldTitle>
      <RadioGroup
        aria-label={copy.icon}
        value={value}
        onValueChange={(next) => onChange(next as ProjectIconId)}
        {...stylex.props(styles.icons)}
      >
        {PROJECT_ICON_IDS.map((id) => (
          <Radio.Root
            key={id}
            value={id}
            aria-label={copy.icons[id]}
            title={copy.icons[id]}
            {...stylex.props(styles.icon, id === value && styles.chosen)}
          >
            <ProjectGlyph icon={id} color={color} size={16} />
          </Radio.Root>
        ))}
      </RadioGroup>
    </Field>
  );
}
