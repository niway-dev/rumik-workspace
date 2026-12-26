import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import {
  Avatar,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@rumik/web-ui";

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.control,
    borderStyle: "none",
    cursor: "pointer",
    display: "flex",
    height: "36px",
    justifyContent: "center",
    padding: 0,
    width: "36px",
  },
});

type Props = {
  email: string;
  name: string;
  onPreferences(): void;
  onSignOut(): void;
};

/**
 * The account control at the foot of the rail: who is signed in, Preferences and Sign out. The
 * workspace switcher stays at the top of the panel; this menu is about the person.
 */
export function AccountMenu({ email, name, onPreferences, onSignOut }: Props) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Account" title="Account" {...stylex.props(styles.trigger)}>
        <Avatar name={name === "" ? email : name} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="right">
        <DropdownMenuLabel>{email}</DropdownMenuLabel>
        <DropdownMenuItem onClick={onPreferences}>Preferences</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onSignOut}>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
