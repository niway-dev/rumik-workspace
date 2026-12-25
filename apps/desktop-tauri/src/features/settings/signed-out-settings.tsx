import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { SettingsPageId } from "@rumik/web-ui";
import { DesktopSettingsPanel } from "./settings-panel";
import { SettingsPage } from "./settings-page";
import { useSettingsHighlight } from "./use-settings-highlight";
import { useSignedOutSettings } from "./use-visible-settings";

const styles = stylex.create({
  root: { display: "flex", flex: "1 1 0", minHeight: 0, minWidth: 0 },
  aside: {
    backgroundColor: v5.side,
    borderInlineEndColor: v5.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: "1px",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    minHeight: 0,
    overflowY: "auto",
    width: "272px",
  },
  content: { display: "flex", flex: "1 1 0", flexDirection: "column", minWidth: 0 },
});

/**
 * Settings before anyone signs in: the pages that belong to this computer. There is no workspace
 * shell and no replica, so nothing here reads one.
 */
export function SignedOutSettings() {
  const visible = useSignedOutSettings();
  const [location, setLocation] = useState<{ page?: SettingsPageId; teamId?: string }>({});
  const [highlight, point] = useSettingsHighlight(location);
  return (
    <div {...stylex.props(styles.root)}>
      <aside {...stylex.props(styles.aside)}>
        <DesktopSettingsPanel
          visible={visible}
          current={location}
          onOpen={(target) => {
            setLocation({ page: target.page });
            point(target);
          }}
        />
      </aside>
      <div {...stylex.props(styles.content)}>
        <SettingsPage visible={visible} location={location} highlight={highlight} />
      </div>
    </div>
  );
}
