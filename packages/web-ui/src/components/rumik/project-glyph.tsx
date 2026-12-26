/** A project's icon in its color, 12px by default: chips, pickers and settings all draw this one. */
import * as stylex from "@stylexjs/stylex";
import type { ProjectIconId } from "@rumik/domain/constants";
import {
  BookOpen,
  Bot,
  Camera,
  Code,
  CreditCard,
  Database,
  Dumbbell,
  Gamepad2,
  Globe,
  Heart,
  Lightbulb,
  MessageCircle,
  Music,
  Palette,
  Plane,
  Radar,
  Rocket,
  Shield,
  ShoppingCart,
  Smartphone,
  Star,
  Terminal,
  Zap,
  type LucideIcon,
} from "lucide-react";

const styles = stylex.create({
  glyph: { display: "block", flexShrink: 0 },
});

/** The cube is the design's own drawing, not a Lucide icon. */
const ICONS: Record<Exclude<ProjectIconId, "cube">, LucideIcon> = {
  rocket: Rocket,
  book: BookOpen,
  lightbulb: Lightbulb,
  code: Code,
  terminal: Terminal,
  database: Database,
  bot: Bot,
  globe: Globe,
  phone: Smartphone,
  chat: MessageCircle,
  radar: Radar,
  shield: Shield,
  zap: Zap,
  star: Star,
  heart: Heart,
  cart: ShoppingCart,
  card: CreditCard,
  dumbbell: Dumbbell,
  plane: Plane,
  palette: Palette,
  camera: Camera,
  music: Music,
  gamepad: Gamepad2,
};

export function ProjectGlyph({
  icon,
  color = "currentColor",
  size = 12,
}: {
  icon: ProjectIconId;
  color?: string;
  size?: number;
}) {
  if (icon !== "cube") {
    const Icon = ICONS[icon];
    return (
      <Icon
        size={size}
        color={color}
        aria-hidden
        data-project-icon={icon}
        {...stylex.props(styles.glyph)}
      />
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
      fill="none"
      data-project-icon={icon}
      {...stylex.props(styles.glyph)}
    >
      <path
        d="M8 1.8 13.5 4.9v6.2L8 14.2 2.5 11.1V4.9z M2.5 4.9 8 8l5.5-3.1 M8 8v6.2"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}
