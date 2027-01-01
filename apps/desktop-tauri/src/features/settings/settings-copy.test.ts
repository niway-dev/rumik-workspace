import { visibleSettings, type SettingsViewer } from "@rumik/web-ui";
import { describe, expect, it } from "vitest";
import { settingsRegistryCopy } from "./settings-copy";

const VIEWER: SettingsViewer = {
  app: "desktop",
  signedIn: true,
  role: "owner",
  developer: true,
  teams: [{ id: "t1", key: "ENG", name: "Engineering", canManage: true, isMember: true }],
};

describe("settings copy", () => {
  it("says in English what the registry says, so the two cannot drift", () => {
    expect(visibleSettings({ ...VIEWER, copy: settingsRegistryCopy("en") })).toEqual(
      visibleSettings(VIEWER),
    );
  });
});
