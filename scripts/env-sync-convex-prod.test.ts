import { describe, expect, it } from "bun:test";

import { buildProdEnvPlan, parseEnvNames, syncProd } from "./env-sync-convex-prod";
import type { RunResult, Runner } from "./infisical";

const BASE_ENV = {
  CONVEX_DEPLOY_KEY: "prod:deafening-kangaroo-399|secret-deploy-key",
  VITE_WEB_URL: "https://rumik.dev/",
  BETTER_AUTH_SECRET: "super-secret-auth-key",
};

describe("buildProdEnvPlan", () => {
  it("refuses to run without CONVEX_DEPLOY_KEY", () => {
    const res = buildProdEnvPlan({ VITE_WEB_URL: "https://rumik.dev" });
    expect("error" in res && res.error).toContain("CONVEX_DEPLOY_KEY");
  });

  it("uses VITE_WEB_URL as SITE_URL fallback, strips trailing slash, and builds Cloudflare + Google plan", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsec",
      EMAIL_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "cf-acct-1",
      CF_EMAIL_API_TOKEN: "cf-tok-secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
      MAIL_REPLY_TO: "contacto@niway.dev",
    });
    expect("desired" in res).toBe(true);
    if (!("desired" in res)) return;
    expect(Object.fromEntries(res.desired)).toEqual({
      SITE_URL: "https://rumik.dev",
      BETTER_AUTH_SECRET: "super-secret-auth-key",
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsec",
      EMAIL_PROVIDER: "cloudflare",
      GITHUB_APP_MANIFEST_SETUP_ENABLED: "false",
      ATTACHMENT_STORE: "convex",
      CF_ACCOUNT_ID: "cf-acct-1",
      CF_EMAIL_API_TOKEN: "cf-tok-secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
      MAIL_REPLY_TO: "contacto@niway.dev",
    });
    expect(res.requireOnDeployment).toEqual([]);
  });

  it("supports Resend provider and prefers CF_ACCOUNT_ID over CLOUDFLARE_ACCOUNT_ID", () => {
    const cfOverride = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "default-acct",
      CF_ACCOUNT_ID: "override-acct",
      CF_EMAIL_API_TOKEN: "tok",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("desired" in cfOverride && cfOverride.desired.get("CF_ACCOUNT_ID")).toBe(
      "override-acct",
    );

    const resend = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
    });
    expect("desired" in resend).toBe(true);
    if (!("desired" in resend)) return;
    expect(Object.fromEntries(resend.desired)).toEqual({
      SITE_URL: "https://rumik.dev",
      BETTER_AUTH_SECRET: "super-secret-auth-key",
      EMAIL_PROVIDER: "resend",
      GITHUB_APP_MANIFEST_SETUP_ENABLED: "false",
      ATTACHMENT_STORE: "convex",
      RESEND_API_KEY: "re_secret",
      MAIL_FROM: "Rumik <no-reply@rumik.dev>",
    });
  });

  it("fails closed on half-configured Google OAuth or missing email credentials without leaking secrets", () => {
    const halfGoogle = buildProdEnvPlan({ ...BASE_ENV, GOOGLE_CLIENT_ID: "gid-only" });
    expect("error" in halfGoogle && halfGoogle.error).toContain("GOOGLE_CLIENT_SECRET");
    expect("error" in halfGoogle && halfGoogle.error).not.toContain("gid-only");

    const missingCfToken = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: "acct-1",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("error" in missingCfToken && missingCfToken.error).toContain("CF_EMAIL_API_TOKEN");

    const missingResendKey = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "resend",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("error" in missingResendKey && missingResendKey.error).toContain("RESEND_API_KEY");

    const unknownProvider = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "postmark",
    });
    expect("error" in unknownProvider && unknownProvider.error).toContain(
      "none | cloudflare | resend",
    );
  });

  it("orders writes so provider credentials come first and EMAIL_PROVIDER last", () => {
    const cf = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "cloudflare",
      CF_ACCOUNT_ID: "acct",
      CF_EMAIL_API_TOKEN: "tok",
      MAIL_FROM: "no-reply@rumik.dev",
      MAIL_REPLY_TO: "contacto@niway.dev",
    });
    expect("desired" in cf && [...cf.desired.keys()].slice(-7)).toEqual([
      "CF_ACCOUNT_ID",
      "CF_EMAIL_API_TOKEN",
      "MAIL_FROM",
      "MAIL_REPLY_TO",
      "EMAIL_PROVIDER",
      "GITHUB_APP_MANIFEST_SETUP_ENABLED",
      "ATTACHMENT_STORE",
    ]);
    const resend = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_k",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("desired" in resend && [...resend.desired.keys()].slice(-5)).toEqual([
      "RESEND_API_KEY",
      "MAIL_FROM",
      "EMAIL_PROVIDER",
      "GITHUB_APP_MANIFEST_SETUP_ENABLED",
      "ATTACHMENT_STORE",
    ]);
  });

  it("writes EMAIL_PROVIDER=none, and no credentials, for none or an unset provider", () => {
    const unset = buildProdEnvPlan({
      ...BASE_ENV,
      RESEND_API_KEY: "re_stale",
      MAIL_FROM: "no-reply@rumik.dev",
    });
    expect("desired" in unset && unset.desired.get("EMAIL_PROVIDER")).toBe("none");
    expect("desired" in unset && [...unset.desired.keys()]).not.toContain("RESEND_API_KEY");
    expect("notices" in unset && unset.notices.join(" ")).toContain("EMAIL_PROVIDER is not set");

    const explicit = buildProdEnvPlan({
      ...BASE_ENV,
      EMAIL_PROVIDER: " None ",
      MAIL_REPLY_TO: "x@y.dev",
    });
    expect("desired" in explicit && explicit.desired.get("EMAIL_PROVIDER")).toBe("none");
    expect("desired" in explicit && explicit.desired.has("MAIL_REPLY_TO")).toBe(false);
    expect("notices" in explicit && explicit.notices).toEqual([]);
  });

  it("allows BETTER_AUTH_SECRET to remain on the deployment when not passed from GitHub", () => {
    const res = buildProdEnvPlan({
      CONVEX_DEPLOY_KEY: "prod:x|y",
      VITE_WEB_URL: "https://rumik.dev",
    });
    expect("requireOnDeployment" in res && res.requireOnDeployment).toEqual(["BETTER_AUTH_SECRET"]);
  });
});

const GITHUB_APP_ENV = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_SLUG: "rumik-test",
  GITHUB_APP_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nsecret-key-body\n-----END PRIVATE KEY-----",
  GITHUB_APP_WEBHOOK_SECRET: "whsec-secret",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "client-secret-value",
};

describe("buildProdEnvPlan: the GitHub integration", () => {
  it("writes only a closed manifest flag when none of the GitHub variables is set", () => {
    const res = buildProdEnvPlan(BASE_ENV);
    expect("desired" in res).toBe(true);
    if (!("desired" in res)) return;
    expect(
      Object.fromEntries(
        [...res.desired].filter(([name]) => /GITHUB|INSTANCE_OPERATOR/.test(name)),
      ),
    ).toEqual({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "false" });
  });

  it("writes the flag first, then the encryption key, the complete App and the operators", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      ...GITHUB_APP_ENV,
      GITHUB_APP_ENCRYPTION_KEY: "enc-key",
      GITHUB_APP_MANIFEST_SETUP_ENABLED: "TRUE",
      INSTANCE_OPERATOR_EMAILS: "ops@rumik.dev",
    });
    expect("desired" in res).toBe(true);
    if (!("desired" in res)) return;
    const names = [...res.desired.keys()].filter((name) => /GITHUB|INSTANCE_OPERATOR/.test(name));
    expect(names).toEqual([
      "GITHUB_APP_MANIFEST_SETUP_ENABLED",
      "GITHUB_APP_ENCRYPTION_KEY",
      "GITHUB_APP_ID",
      "GITHUB_APP_SLUG",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_WEBHOOK_SECRET",
      "GITHUB_APP_CLIENT_ID",
      "GITHUB_APP_CLIENT_SECRET",
      "INSTANCE_OPERATOR_EMAILS",
    ]);
    expect(res.desired.get("GITHUB_APP_MANIFEST_SETUP_ENABLED")).toBe("true");
    expect(res.notices.join(" ")).not.toContain("GITHUB_APP_ENCRYPTION_KEY");
  });

  it("warns when an App has no dedicated encryption key", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, ...GITHUB_APP_ENV });
    expect("notices" in res && res.notices.join(" ")).toContain("GITHUB_APP_ENCRYPTION_KEY");
  });

  it("warns about the missing encryption key when only the manifest flow is enabled", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    expect("notices" in res && res.notices.join(" ")).toContain("GITHUB_APP_ENCRYPTION_KEY");
  });

  it("fails closed on a partial App, naming the missing variables and no value", () => {
    const {
      GITHUB_APP_CLIENT_SECRET: _a,
      GITHUB_APP_WEBHOOK_SECRET: _b,
      ...partial
    } = GITHUB_APP_ENV;
    const res = buildProdEnvPlan({ ...BASE_ENV, ...partial });
    expect("error" in res).toBe(true);
    if (!("error" in res)) return;
    expect(res.error).toContain("GITHUB_APP_WEBHOOK_SECRET");
    expect(res.error).toContain("GITHUB_APP_CLIENT_SECRET");
    expect(res.error).not.toContain("rumik-test");
    expect(res.error).not.toContain("secret-key-body");
  });

  it("refuses a manifest flag that is not true or false", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, GITHUB_APP_MANIFEST_SETUP_ENABLED: "yes" });
    expect("error" in res && res.error).toContain("GITHUB_APP_MANIFEST_SETUP_ENABLED");
  });

  it("lets the operator variables stand alone, with no App", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      GITHUB_APP_MANIFEST_SETUP_ENABLED: "false",
      INSTANCE_OPERATOR_EMAILS: "ops@rumik.dev",
    });
    expect("desired" in res && res.desired.get("INSTANCE_OPERATOR_EMAILS")).toBe("ops@rumik.dev");
  });
});

const R2_ENV = {
  R2_ACCOUNT_ID: "acct-test",
  R2_ACCESS_KEY_ID: "key-id-test",
  R2_SECRET_ACCESS_KEY: "secret-test",
  R2_BUCKET: "rumik-files",
};

describe("buildProdEnvPlan: the attachment store", () => {
  const storeEntries = (res: ReturnType<typeof buildProdEnvPlan>) =>
    "desired" in res
      ? [...res.desired].filter(([name]) => /^(R2_|ATTACHMENT_STORE)/.test(name))
      : [];

  it("writes the convex default when nothing is set, so a removed variable falls back", () => {
    expect(storeEntries(buildProdEnvPlan(BASE_ENV))).toEqual([["ATTACHMENT_STORE", "convex"]]);
  });

  it("writes the four R2 values, then the store selector last", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, ...R2_ENV, ATTACHMENT_STORE: "R2" });
    expect(storeEntries(res).map(([name]) => name)).toEqual([
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET",
      "ATTACHMENT_STORE",
    ]);
    expect(storeEntries(res).at(-1)).toEqual(["ATTACHMENT_STORE", "r2"]);
  });

  it("lets credentials be staged while uploads still use convex, with a notice", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, ...R2_ENV });
    expect(storeEntries(res).at(-1)).toEqual(["ATTACHMENT_STORE", "convex"]);
    expect("notices" in res && res.notices.join(" ")).toContain("ATTACHMENT_STORE is convex");
  });

  it("fails closed on a partial R2 set, naming the missing variables and no value", () => {
    const { R2_BUCKET: _a, R2_SECRET_ACCESS_KEY: _b, ...partial } = R2_ENV;
    const res = buildProdEnvPlan({ ...BASE_ENV, ...partial });
    expect("error" in res).toBe(true);
    if (!("error" in res)) return;
    expect(res.error).toContain("R2_BUCKET");
    expect(res.error).toContain("R2_SECRET_ACCESS_KEY");
    expect(res.error).not.toContain("key-id-test");
  });

  it("refuses r2 with no credentials", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, ATTACHMENT_STORE: "r2" });
    expect("error" in res && res.error).toContain("R2_*");
  });

  it("refuses an unknown store", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, ATTACHMENT_STORE: "s3" });
    expect("error" in res && res.error).toContain("ATTACHMENT_STORE");
  });
});

describe("parseEnvNames", () => {
  it("reads names from plain or dotenv-style lines and ignores blanks", () => {
    expect([...parseEnvNames("SITE_URL\n\nBETTER_AUTH_SECRET=\nexport X_1=v\n")]).toEqual([
      "SITE_URL",
      "BETTER_AUTH_SECRET",
      "X_1",
    ]);
  });
});

describe("syncProd", () => {
  it("sets changed values through stdin, skips unchanged values, and never logs secret values", () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "old-secret"],
    ]);
    const convex: Runner = (args, options): RunResult => {
      calls.push({ args, stdin: options?.stdin });
      if (args[0] === "env" && args[1] === "get") {
        const val = remote.get(args[2]!);
        return val !== undefined
          ? { exitCode: 0, stdout: `${val}\n`, stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "not found" };
      }
      if (args[0] === "env" && args[1] === "set") {
        remote.set(args[2]!, options?.stdin ?? "");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };

    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: {
        ...BASE_ENV,
        EMAIL_PROVIDER: "cloudflare",
        CLOUDFLARE_ACCOUNT_ID: "acct-1",
        CF_EMAIL_API_TOKEN: "cf-very-secret-token",
        MAIL_FROM: "Rumik <no-reply@rumik.dev>",
      },
      log: (line) => logs.push(line),
    });

    expect(code).toBe(0);
    expect(remote.get("BETTER_AUTH_SECRET")).toBe("super-secret-auth-key");
    expect(remote.get("CF_EMAIL_API_TOKEN")).toBe("cf-very-secret-token");
    expect(calls.find((c) => c.args[1] === "set" && c.args[2] === "SITE_URL")).toBeUndefined();
    expect(calls.find((c) => c.args[1] === "set" && c.args[2] === "CF_EMAIL_API_TOKEN")).toEqual({
      args: ["env", "set", "CF_EMAIL_API_TOKEN"],
      stdin: "cf-very-secret-token",
    });
    const combinedLogs = logs.join("\n");
    expect(combinedLogs).not.toContain("cf-very-secret-token");
    expect(combinedLogs).not.toContain("super-secret-auth-key");
  });

  function fakeConvex(remote: Map<string, string>) {
    const sets: string[] = [];
    const convex: Runner = (args, options): RunResult => {
      if (args[1] === "list") {
        return { exitCode: 0, stdout: [...remote.keys()].join("\n") + "\n", stderr: "" };
      }
      if (args[1] === "get") {
        const val = remote.get(args[2]!);
        return val !== undefined
          ? { exitCode: 0, stdout: `${val}\n`, stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "not found" };
      }
      if (args[1] === "set") {
        sets.push(args[2]!);
        remote.set(args[2]!, options?.stdin ?? "");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };
    return { convex, sets };
  }

  it("writes provider credentials before EMAIL_PROVIDER, so a mid-sync failure keeps old email working", () => {
    const { convex, sets } = fakeConvex(new Map());
    const code = syncProd({
      convex,
      processEnv: {
        ...BASE_ENV,
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_k",
        MAIL_FROM: "no-reply@rumik.dev",
        MAIL_REPLY_TO: "contacto@niway.dev",
      },
      log: () => {},
    });
    expect(code).toBe(0);
    expect(sets).toEqual([
      "SITE_URL",
      "BETTER_AUTH_SECRET",
      "RESEND_API_KEY",
      "MAIL_FROM",
      "MAIL_REPLY_TO",
      "EMAIL_PROVIDER",
      "GITHUB_APP_MANIFEST_SETUP_ENABLED",
      "ATTACHMENT_STORE",
    ]);
  });

  it("stops before EMAIL_PROVIDER when a credential write fails", () => {
    const { convex, sets } = fakeConvex(new Map([["EMAIL_PROVIDER", "cloudflare"]]));
    const failing: Runner = (args, options) =>
      args[1] === "set" && args[2] === "MAIL_FROM"
        ? { exitCode: 1, stdout: "", stderr: "boom" }
        : convex(args, options);
    const code = syncProd({
      convex: failing,
      processEnv: {
        ...BASE_ENV,
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_k",
        MAIL_FROM: "no-reply@rumik.dev",
      },
      log: () => {},
    });
    expect(code).toBe(1);
    expect(sets).not.toContain("EMAIL_PROVIDER");
  });

  it("switches stale cloudflare/resend to none when EMAIL_PROVIDER is unset in CI", () => {
    const remote = new Map([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "cloudflare"],
      ["CF_EMAIL_API_TOKEN", "old"],
    ]);
    const { convex, sets } = fakeConvex(remote);
    const logs: string[] = [];
    const code = syncProd({ convex, processEnv: BASE_ENV, log: (l) => logs.push(l) });
    expect(code).toBe(0);
    expect(sets).toEqual([
      "EMAIL_PROVIDER",
      "GITHUB_APP_MANIFEST_SETUP_ENABLED",
      "ATTACHMENT_STORE",
    ]);
    expect(remote.get("EMAIL_PROVIDER")).toBe("none");
    expect(logs.join("\n")).toContain("warning: EMAIL_PROVIDER is not set");
  });

  it("keeps BETTER_AUTH_SECRET only when `env list --names-only` names it", () => {
    const processEnv = { CONVEX_DEPLOY_KEY: "prod:x|y", VITE_WEB_URL: "https://rumik.dev" };
    const present = fakeConvex(new Map([["BETTER_AUTH_SECRET", "kept"]]));
    expect(syncProd({ convex: present.convex, processEnv, log: () => {} })).toBe(0);

    // `env get` answering exit 0 with blank output must not count as present.
    const blankGet: Runner = (args) =>
      args[1] === "list"
        ? { exitCode: 0, stdout: "SITE_URL\n", stderr: "" }
        : { exitCode: 0, stdout: "\n", stderr: "" };
    const logs: string[] = [];
    expect(syncProd({ convex: blankGet, processEnv, log: (l) => logs.push(l) })).toBe(1);
    expect(logs.join("\n")).toContain("missing on the Convex deployment");
  });

  it("fails closed when `env list` itself fails", () => {
    const processEnv = { CONVEX_DEPLOY_KEY: "prod:x|y", VITE_WEB_URL: "https://rumik.dev" };
    const logs: string[] = [];
    const code = syncProd({
      convex: () => ({ exitCode: 2, stdout: "", stderr: "offline" }),
      processEnv,
      log: (l) => logs.push(l),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("convex env list failed");
  });

  it("fails if BETTER_AUTH_SECRET is omitted in CI and absent on the Convex deployment", () => {
    const convex: Runner = (): RunResult => ({ exitCode: 0, stdout: "SITE_URL\n", stderr: "" });
    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: {
        CONVEX_DEPLOY_KEY: "prod:x|y",
        VITE_WEB_URL: "https://rumik.dev",
      },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("BETTER_AUTH_SECRET");
  });
});
