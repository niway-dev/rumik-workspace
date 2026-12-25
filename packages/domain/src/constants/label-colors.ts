// The colors offered when a label is created or recolored. They are shortcuts, not a limit: the
// server takes any `#rrggbb`, and the editor keeps a field to type one.
export const LABEL_COLOR_PRESETS = [
  { id: "gray", value: "#6b7280" },
  { id: "red", value: "#ef4444" },
  { id: "orange", value: "#f97316" },
  { id: "amber", value: "#f59e0b" },
  { id: "green", value: "#22c55e" },
  { id: "teal", value: "#14b8a6" },
  { id: "blue", value: "#3b82f6" },
  { id: "violet", value: "#8b5cf6" },
  { id: "pink", value: "#ec4899" },
] as const;

export type LabelColorPresetId = (typeof LABEL_COLOR_PRESETS)[number]["id"];

export const DEFAULT_LABEL_COLOR: string = LABEL_COLOR_PRESETS[0].value;
