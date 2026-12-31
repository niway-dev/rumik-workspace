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

  it("leaves no page or setting of the Spanish sidebar and search in English", () => {
    const english = visibleSettings(VIEWER);
    const spanish = visibleSettings({ ...VIEWER, copy: settingsRegistryCopy("es") });
    const words = (visible: typeof english) =>
      visible.pages.flatMap((page) => [
        page.description,
        ...page.settings.map((setting) => setting.hint),
      ]);
    const untranslated = words(spanish).filter(
      (word, index) => word !== "" && word === words(english)[index],
    );
    expect(untranslated).toEqual([]);
  });
});
