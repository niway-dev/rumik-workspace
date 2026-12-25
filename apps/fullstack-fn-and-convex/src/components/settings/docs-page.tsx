import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { toast } from "sonner";
import { Button, SettingsGroup, SettingsRow } from "@rumik/web-ui";

import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { settingText } from "@/lib/settings/settings-text";

/** Installs the CLI, teaches the local agent its workflow, then checks the setup. */
export const CLI_INSTALL_COMMAND = "bun add -g rumik-cli && rumik skill install && rumik doctor";

const styles = stylex.create({
  command: {
    color: v5.ink2,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    marginBlockStart: "4px",
    wordBreak: "break-word",
  },
});

/** The Markdown mirror is the desktop's; the web offers the CLI. */
export function DocsPage() {
  const text = settingText("rumik-cli");
  return (
    <WebSettingsPage page="docs">
      <SettingsGroup title="For AI agents" scope="device">
        <SettingsRow
          settingId="rumik-cli"
          label={text.label}
          hint={
            <>
              {text.hint}
              <code {...stylex.props(styles.command)}>{CLI_INSTALL_COMMAND}</code>
            </>
          }
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(CLI_INSTALL_COMMAND).then(
                () => toast.success("Install command copied"),
                () => toast.error("Could not copy. Select the command and copy it."),
              );
            }}
          >
            Copy install command
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </WebSettingsPage>
  );
}
