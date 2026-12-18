import * as stylex from "@stylexjs/stylex";
import { Box, CalendarClock, SquareTerminal, User } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Avatar } from "../avatar";
import { PriorityIcon, type Priority } from "../priority-icon";
import { StatusGlyph } from "../status-glyph";
import type { FilterMenuOption } from "./types";

const styles = stylex.create({
  slot: {
    alignItems: "center",
    display: "inline-flex",
    flexShrink: 0,
    height: "14px",
    justifyContent: "center",
    width: "14px",
  },
  icon: { color: v5.ink2 },
  muted: { color: v5.ink3 },
  dot: { borderRadius: "50%", display: "block", height: "8px", width: "8px" },
  dotColor: (color: string) => ({ backgroundColor: color }),
  // A smaller avatar, so a person sits in the same 14px slot as every other glyph.
  avatar: { display: "inline-flex", transform: "scale(0.78)" },
});

const PRIORITIES = new Set(["0", "1", "2", "3", "4"]);

/**
 * The small mark of one filter value, the same one the list draws for it: a status ring, the
 * priority bars, a label's color dot, a member's initials. A field with no per-value mark gets
 * its own icon, so every row of the menu lines up. Decorative: the value's name is always next
 * to it.
 */
export function FilterOptionGlyph({ field, option }: { field: string; option: FilterMenuOption }) {
  return (
    <span aria-hidden {...stylex.props(styles.slot)}>
      {glyphOf(field, option)}
    </span>
  );
}

function glyphOf(field: string, option: FilterMenuOption) {
  if (option.category !== undefined) {
    return (
      <StatusGlyph
        category={option.category}
        label={option.label}
        specReview={option.label === "Spec Review"}
      />
    );
  }
  if (option.color !== undefined) {
    return <span {...stylex.props(styles.dot, styles.dotColor(option.color))} />;
  }
  switch (field) {
    case "priority":
      return PRIORITIES.has(option.value) ? (
        <PriorityIcon priority={Number(option.value) as Priority} />
      ) : null;
    case "assignee":
      if (option.value === "none") {
        return (
          <span {...stylex.props(styles.avatar)}>
            <Avatar name={null} />
          </span>
        );
      }
      if (option.value === "me") return <User size={13} {...stylex.props(styles.icon)} />;
      return (
        <span {...stylex.props(styles.avatar)}>
          <Avatar name={option.label} />
        </span>
      );
    case "project":
      return (
        <Box size={13} {...stylex.props(option.value === "none" ? styles.muted : styles.icon)} />
      );
    case "due":
      return <CalendarClock size={13} {...stylex.props(styles.icon)} />;
    case "lease":
      return (
        <SquareTerminal
          size={13}
          {...stylex.props(option.value === "none" ? styles.muted : styles.icon)}
        />
      );
    default:
      return null;
  }
}
