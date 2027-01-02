import { resolveBodyInput } from "@rumik/agent-sdk";
import { describe, expect, it } from "vitest";
import { GLOBAL_OPTIONS } from "../src/args";
import { GUIDE_TOPICS, readGuide } from "../src/guides";
import { COMMANDS } from "../src/main";
import { readSkill } from "../src/skill";
import { codeOf, commandsIn, notShownIn, problemsWith } from "./commandText";
import { makeEnv } from "./harness";
import pkg from "../package.json" with { type: "json" };

const TOPICS = GUIDE_TOPICS.map((topic) => [topic, readGuide(topic)] as const);
const SKILL = readSkill();

describe("rumik guide <topic>", () => {
  it("prints each topic with no credential and no request", async () => {
    const env = makeEnv({ env: {} });
    for (const [topic, text] of TOPICS) {
      const r = await env.rumik(["guide", topic]);
      expect(r.code).toBe(0);
      expect(r.out).toBe(text);
      expect((await env.rumik(["guide", topic, "--json"])).json).toEqual({ guide: text, topic });
    }
    expect(env.server.calls).toHaveLength(0);
  });

  it("ends the plain guide with the topic list", async () => {
    const env = makeEnv({ env: {} });
    const list = GUIDE_TOPICS.join(", ");
    expect((await env.rumik(["guide"])).out.trimEnd().endsWith(`: ${list}`)).toBe(true);
    expect((await env.rumik(["guide", "--json"])).json.topics).toEqual([...GUIDE_TOPICS]);
  });

  it("lists the topics when the one asked for does not exist", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["guide", "billing", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error).toMatchObject({ field: "topic", options: [...GUIDE_TOPICS] });
    expect((await env.rumik(["guide", "../package"])).code).toBe(2);
  });

  it("is shipped: package.json lists guides in files", () => {
    expect(pkg.files).toContain("guides");
  });
});

describe("the topics and the command table", () => {
  it("shows every command and every flag in at least one topic", () => {
    expect(notShownIn(TOPICS.map(([, text]) => text))).toEqual([]);
  });

  it("fails for a flag that no document shows", () => {
    const without = TOPICS.map(([, text]) => text.replaceAll("--from-team", "--team"));
    expect(notShownIn(without)).toEqual(["import linear --from-team"]);
  });

  it.each([...TOPICS, ["SKILL.md", SKILL] as const])(
    "%s writes only commands and flags that exist",
    (_name, text) => {
      expect(commandsIn(text).flatMap(problemsWith)).toEqual([]);
      const flags = new Set([
        ...Object.keys(GLOBAL_OPTIONS),
        ...COMMANDS.flatMap((command) => Object.keys(command.options)),
        "version",
      ]);
      const bare = codeOf(text).filter((code) => code.startsWith("--"));
      for (const code of bare) {
        expect(flags.has(code.slice(2).split(/[ =]/)[0]!), code).toBe(true);
      }
    },
  );

  it("names every flag of the import in the skill's import section and in its topic", () => {
    const section = SKILL.slice(SKILL.indexOf("## 6."), SKILL.indexOf("## 7."));
    const command = COMMANDS.find((c) => c.path.join(" ") === "import linear")!;
    for (const flag of Object.keys(command.options)) {
      expect(section, `--${flag}`).toContain(`--${flag}`);
      expect(readGuide("import"), `--${flag}`).toContain(`--${flag}`);
    }
  });

  it("writes the skill and every topic in Markdown the CLI itself accepts", () => {
    const body = SKILL.replace(/^---\n[\s\S]*?\n---\n/, "");
    for (const [name, text] of [["skill", body], ...TOPICS] as const) {
      expect(() => resolveBodyInput({ markdown: text }, name), name).not.toThrow();
    }
  });

  it("is right that a comment is sent as written while a description is checked", async () => {
    const env = makeEnv();
    const refused = await env.rumik(["issues", "update", "CORE-11", "--body", "<b>x</b>"]);
    expect(refused.code).toBe(2);
    const comment = await env.rumik(["comments", "add", "CORE-11", "--body", "<b>x</b>"]);
    expect(comment.code).toBe(0);
    expect(readGuide("markdown")).toContain("Comments are not converted or checked");
  });

  it("sends an agent to capabilities and to every topic from the skill", () => {
    expect(SKILL).toContain(
      "Run `rumik capabilities` before you tell a person that something cannot be done.",
    );
    for (const topic of GUIDE_TOPICS) expect(SKILL).toContain(`rumik guide ${topic}`);
  });
});
