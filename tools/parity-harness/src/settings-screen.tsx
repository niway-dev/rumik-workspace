/**
 * The Settings shell (rail, sidebar with search, one page) with sample data, for comparing with
 * the approved design. ?view=settings, add &page=shortcuts or &page=members.
 */
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  buildAreaPanel,
  ChoiceMenu,
  findSettingsPage,
  Keycap,
  NavShell,
  SettingsGroup,
  SettingsPage,
  SettingsPanel,
  SettingsRow,
  SettingsTable,
  SyncFooter,
  visibleSettings,
  type SettingsPageId,
  type SettingsTarget,
} from "@rumik/web-ui";
import { useState, type ReactNode } from "react";

const styles = stylex.create({
  segmented: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    gap: "2px",
    padding: "1px",
  },
  bare: { display: "flex", flexDirection: "column", height: "100%" },
  keys: { display: "inline-flex", gap: "4px" },
  muted: { color: v5.ink2, fontSize: typeScale.label },
  footer: { paddingBlock: "10px", paddingInline: "14px" },
});

const TEAMS = [
  { id: "eng", name: "Engineering", key: "ENG", canManage: true, isMember: true },
  { id: "des", name: "Design", key: "DES", canManage: true, isMember: true },
  { id: "ops", name: "Operations", key: "OPS", canManage: true, isMember: true },
];

const visible = visibleSettings({ app: "desktop", signedIn: true, role: "owner", teams: TEAMS });
const noop = () => {};

function Choice({ label, options }: { label: string; options: readonly string[] }) {
  const [value, setValue] = useState(options[0]!);
  return (
    <ChoiceMenu
      field
      label={label}
      value={value}
      options={options.map((option) => ({ value: option, label: option }))}
      onChange={setValue}
    />
  );
}

function Theme() {
  const [theme, setTheme] = useState("System");
  return (
    <span role="group" aria-label="Theme" {...stylex.props(styles.segmented)}>
      {["System", "Light", "Dark"].map((option) => (
        <Button
          key={option}
          type="button"
          size="sm"
          variant={option === theme ? "secondary" : "ghost"}
          aria-pressed={option === theme}
          onClick={() => setTheme(option)}
        >
          {option}
        </Button>
      ))}
    </span>
  );
}

function Keys({ keys }: { keys: readonly string[] }) {
  return (
    <span {...stylex.props(styles.keys)}>
      {keys.map((key) => (
        <Keycap key={key}>{key}</Keycap>
      ))}
    </span>
  );
}

const PREFERENCES = (
  <>
    <SettingsGroup title="Appearance" scope="device">
      <SettingsRow settingId="theme" label="Theme" hint="System follows your operating system.">
        <Theme />
      </SettingsRow>
      <SettingsRow
        settingId="language"
        label="Language"
        hint="Applies to the window and the tray menu."
      >
        <Choice label="Language" options={["English", "Español"]} />
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup title="Reading" scope="device">
      <SettingsRow settingId="text-size" label="Text size" hint="Issue descriptions and docs.">
        <Choice label="Text size" options={["Default", "Large"]} />
      </SettingsRow>
      <SettingsRow settingId="reading-font" label="Font" hint="Issue descriptions and docs.">
        <Choice label="Font" options={["Sans", "Serif"]} />
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup title="Dates" scope="account">
      <SettingsRow
        settingId="time-zone"
        label="Time zone"
        hint="Decides what Today and This week mean for you."
      >
        <Choice label="Time zone" options={["Workspace zone (America/Lima)", "UTC"]} />
      </SettingsRow>
      <SettingsRow
        settingId="week-start"
        label="Week starts on"
        hint="Used by This week and the calendar."
      >
        <Choice label="Week starts on" options={["Monday", "Sunday"]} />
      </SettingsRow>
    </SettingsGroup>
  </>
);

const SHORTCUTS = (
  <>
    <SettingsGroup title="From any app" scope="device">
      {[
        ["global-shortcut-new-note", "New Quick Note", ["⌘", "^", "N"]] as const,
        ["global-shortcut-toggle-record", "Toggle dictation", ["^", "⌥", "D"]] as const,
      ].map(([id, label, keys]) => (
        <SettingsRow key={id} settingId={id} label={label}>
          <Keys keys={keys} />
          <Button type="button" variant="outline" size="sm">
            Change
          </Button>
        </SettingsRow>
      ))}
      <SettingsRow settingId="global-shortcut-open-notes" label="Open Notes">
        <span {...stylex.props(styles.muted)}>Not set</span>
        <Button type="button" variant="outline" size="sm">
          Change
        </Button>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup title="Inside Rumik" scope="device">
      <SettingsRow label="Command menu">
        <Keys keys={["⌘", "K"]} />
      </SettingsRow>
      <SettingsRow label="Create issue">
        <Keys keys={["C"]} />
      </SettingsRow>
    </SettingsGroup>
  </>
);

const MEMBERS = (
  <SettingsGroup title="People" scope="workspace" bare>
    <SettingsTable
      label="People"
      settingId="people"
      columns={[
        { key: "name", header: "Name", width: "34%" },
        { key: "email", header: "Email" },
        { key: "role", header: "Role", width: "20%" },
      ]}
      rows={[
        { id: "1", cells: ["Ada Reyes", "ada@example.com", "Owner"] },
        { id: "2", cells: ["Bruno Salas", "bruno@example.com", "Admin"] },
        { id: "3", cells: ["Carla Nunez", "carla@example.com", "Member"] },
      ]}
    />
  </SettingsGroup>
);

const BODIES: Partial<Record<SettingsPageId, ReactNode>> = {
  preferences: PREFERENCES,
  shortcuts: SHORTCUTS,
  members: MEMBERS,
};

export function SettingsScreen() {
  const [open, setOpen] = useState<{ target: SettingsTarget; visit: number }>(() => ({
    target: {
      page: (new URLSearchParams(window.location.search).get("page") ??
        "preferences") as SettingsPageId,
      teamId: "eng",
    },
    visit: 0,
  }));
  const { target, visit } = open;
  const found = findSettingsPage(visible, target);
  const page =
    found === null ? null : (
      <SettingsPage
        title={found.page.title}
        description={found.page.description}
        crumb={found.team ? [found.team.name] : undefined}
        teamName={found.team?.name}
        action={
          found.page.id === "members" ? <Button type="button">Invite people</Button> : undefined
        }
        target={target.settingId ?? null}
        targetKey={visit}
      >
        {BODIES[found.page.id] ?? (
          <SettingsGroup title={found.page.title} scope={found.page.settings[0]?.scope}>
            {found.page.settings.map((setting) => (
              <SettingsRow
                key={setting.id}
                settingId={setting.id}
                label={setting.label}
                hint={setting.hint || undefined}
              />
            ))}
          </SettingsGroup>
        )}
      </SettingsPage>
    );
  // &bare draws the page alone, for the narrow layout: the shell around it is each app's.
  if (new URLSearchParams(window.location.search).has("bare")) {
    return <div {...stylex.props(styles.bare)}>{page}</div>;
  }

  return (
    <NavShell
      rail={{ app: "desktop", area: "settings", resolve: () => ({ onClick: noop }) }}
      panel={{
        model: buildAreaPanel({
          area: "settings",
          app: "desktop",
          teams: [],
          current: null,
          settingsSlot: true,
        }),
        resolve: () => ({ onClick: noop }),
        slots: {
          settings: (
            <SettingsPanel
              visible={visible}
              current={{
                page: target.page,
                ...(found?.team ? { teamId: found.team.id } : {}),
              }}
              resolve={(next) => ({
                onClick: () => setOpen({ target: next, visit: visit + 1 }),
              })}
            />
          ),
        },
        footer: (
          <div {...stylex.props(styles.footer)}>
            <SyncFooter
              status={{ state: "idle", pending: 0, rejected: 0 }}
              items={[]}
              reasonOf={() => ""}
              onCopy={async () => {}}
              onDismiss={noop}
            />
          </div>
        ),
      }}
    >
      {page}
    </NavShell>
  );
}
