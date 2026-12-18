import {
  Box,
  CircleDashed,
  Clock,
  SignalHigh,
  SquareTerminal,
  Tag,
  User,
  type LucideIcon,
} from "lucide-react";
import type { FilterMenuGroup } from "./types";

/**
 * The glyph of each filter field, keyed by the field name the screens pass in. The shared domain
 * builder does not carry icons (it is UI-free), so the web-ui supplies them here.
 */
const FIELD_ICONS: Record<string, LucideIcon> = {
  statusCategory: CircleDashed,
  statusIds: CircleDashed,
  assignee: User,
  priority: SignalHigh,
  project: Box,
  labels: Tag,
  lease: SquareTerminal,
  due: Clock,
};

/** A group's icon: the one it carries, else the icon of its field, else none. */
export function filterGroupIcon(group: FilterMenuGroup): LucideIcon | undefined {
  return group.icon ?? FIELD_ICONS[group.field];
}
