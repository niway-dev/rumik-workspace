import { describe, expect, it } from "bun:test";

import { MIN_ADMIN_KIT_SECRET_LENGTH as KIT_MINIMUM } from "../packages/convex-api/convex/lib/adminKitConfig";
import { MIN_AUTH_PROXY_SECRET_LENGTH as PROXY_MINIMUM } from "../packages/convex-api/convex/lib/visitorAddress";
import { MIN_OPS_SECRET_LENGTH } from "../packages/convex-api/convex/lib/opsRoutes";
import { DEFAULT_TRIAL_LIMITS, UNLIMITED } from "../packages/convex-api/convex/lib/trialQuotas";
import {
  buildProdEnvPlan,
  MIN_ADMIN_KIT_SECRET_LENGTH,
  MIN_AUTH_PROXY_SECRET_LENGTH,
  MIN_OPS_API_SECRET_LENGTH,
  parseEnvNames,
  syncProd,
} from "./env-sync-convex-prod";
import type { RunResult, Runner } from "./infisical";

const OPS_SECRET = "ops-secret-value-that-is-long-enough-123456";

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
      TRIAL_SANDBOX_MODE: "false",
      SIGNUP_INVITE_ONLY: "false",
      OPS_API_SECRET: OPS_SECRET,
      OPS_REQUIRE_OPERATOR: "false",
      RUMIK_INSTANCE_NAME: "Rumik Cloud",
      RUMIK_INSTANCE_MODE: "cloud",
      RUMIK_INSTANCE_LOGO_URL: "/logo.png",
      AUTH_PROXY_SECRET: "p".repeat(32),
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

  it("leaves TRIAL_SANDBOX_MODE untouched when unset (fail-closed) and writes false only when explicitly false", () => {
    const unset = buildProdEnvPlan({ ...BASE_ENV });
    expect("desired" in unset && unset.desired.has("TRIAL_SANDBOX_MODE")).toBe(false);
    expect("notices" in unset && unset.notices.join(" ")).toContain(
      "TRIAL_SANDBOX_MODE is not set",
    );

    // Refuses to silently ignore trial overrides when TRIAL_SANDBOX_MODE was forgotten.
    const orphanOverride = buildProdEnvPlan({
      ...BASE_ENV,
      TRIAL_MAX_WORKSPACES: "2",
    });
    expect("error" in orphanOverride && orphanOverride.error).toContain("TRIAL_SANDBOX_MODE");

    const explicit = buildProdEnvPlan({
      ...BASE_ENV,
      TRIAL_SANDBOX_MODE: "false",
      TRIAL_MAX_WORKSPACES: "2",
      TRIAL_ALLOW_AGENT_KEYS: "true",
    });
    expect("desired" in explicit && explicit.desired.get("TRIAL_SANDBOX_MODE")).toBe("false");
    expect("desired" in explicit && explicit.desired.has("TRIAL_MAX_WORKSPACES")).toBe(false);
    expect("desired" in explicit && explicit.desired.has("TRIAL_ALLOW_AGENT_KEYS")).toBe(false);
  });

  it("writes all trial cap defaults matching DEFAULT_TRIAL_LIMITS before TRIAL_SANDBOX_MODE=true", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      TRIAL_SANDBOX_MODE: "true",
    });
    expect("desired" in res).toBe(true);
    if (!("desired" in res)) return;
    expect([...res.desired.entries()].slice(-7)).toEqual([
      ["TRIAL_MAX_WORKSPACES", String(DEFAULT_TRIAL_LIMITS.maxWorkspaces)],
      ["TRIAL_MAX_MEMBERS_PER_WORKSPACE", DEFAULT_TRIAL_LIMITS.maxMembersPerWorkspace ?? UNLIMITED],
      ["TRIAL_MAX_TEAMS_PER_WORKSPACE", String(DEFAULT_TRIAL_LIMITS.maxTeamsPerWorkspace)],
      ["TRIAL_MAX_ISSUES_PER_WORKSPACE", String(DEFAULT_TRIAL_LIMITS.maxIssuesPerWorkspace)],
      ["TRIAL_MAX_DOCS_PER_WORKSPACE", String(DEFAULT_TRIAL_LIMITS.maxDocsPerWorkspace)],
      ["TRIAL_ALLOW_AGENT_KEYS", String(DEFAULT_TRIAL_LIMITS.allowAgentKeys)],
      ["TRIAL_SANDBOX_MODE", "true"],
    ]);
  });

  it("syncs explicit trial quota overrides normalized before TRIAL_SANDBOX_MODE=true", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      TRIAL_SANDBOX_MODE: "true",
      TRIAL_MAX_WORKSPACES: " 2 ",
      TRIAL_MAX_MEMBERS_PER_WORKSPACE: "10",
      TRIAL_MAX_TEAMS_PER_WORKSPACE: "3",
      TRIAL_MAX_ISSUES_PER_WORKSPACE: "0250",
      TRIAL_MAX_DOCS_PER_WORKSPACE: "25",
      TRIAL_ALLOW_AGENT_KEYS: "true",
    });
    expect("desired" in res).toBe(true);
    if (!("desired" in res)) return;
    expect([...res.desired.entries()].slice(-7)).toEqual([
      ["TRIAL_MAX_WORKSPACES", "2"],
      ["TRIAL_MAX_MEMBERS_PER_WORKSPACE", "10"],
      ["TRIAL_MAX_TEAMS_PER_WORKSPACE", "3"],
      ["TRIAL_MAX_ISSUES_PER_WORKSPACE", "250"],
      ["TRIAL_MAX_DOCS_PER_WORKSPACE", "25"],
      ["TRIAL_ALLOW_AGENT_KEYS", "true"],
      ["TRIAL_SANDBOX_MODE", "true"],
    ]);
  });

  it("takes unlimited for members only", () => {
    const plan = (name: string) =>
      buildProdEnvPlan({ ...BASE_ENV, TRIAL_SANDBOX_MODE: "true", [name]: "unlimited" });
    const members = plan("TRIAL_MAX_MEMBERS_PER_WORKSPACE");
    expect("desired" in members && members.desired.get("TRIAL_MAX_MEMBERS_PER_WORKSPACE")).toBe(
      "unlimited",
    );
    expect("error" in plan("TRIAL_MAX_DOCS_PER_WORKSPACE")).toBe(true);
  });

  it("syncs the storage quota switch only when it is true or false", () => {
    const value = (raw?: string) => {
      const res = buildProdEnvPlan({ ...BASE_ENV, STORAGE_QUOTA_ENFORCED: raw });
      return "error" in res ? res.error : res.desired.get("STORAGE_QUOTA_ENFORCED");
    };
    expect(value("true")).toBe("true");
    expect(value("false")).toBe("false");
    expect(value()).toBeUndefined();
    expect(value("yes")).toContain("STORAGE_QUOTA_ENFORCED");
  });

  it("fails closed on invalid trial quota env values without leaking the value", () => {
    for (const bad of ["TRUE", "1", "yes", "ture"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, TRIAL_SANDBOX_MODE: bad });
      expect("error" in res && res.error).toContain("TRIAL_SANDBOX_MODE");
      expect("error" in res && res.error).not.toContain(bad);
    }
    for (const key of [
      "TRIAL_MAX_WORKSPACES",
      "TRIAL_MAX_MEMBERS_PER_WORKSPACE",
      "TRIAL_MAX_TEAMS_PER_WORKSPACE",
      "TRIAL_MAX_ISSUES_PER_WORKSPACE",
      "TRIAL_MAX_DOCS_PER_WORKSPACE",
    ]) {
      for (const bad of ["0", "-1", "1.5", "secret-val", "99999999999999999999"]) {
        const res = buildProdEnvPlan({ ...BASE_ENV, [key]: bad });
        expect("error" in res && res.error).toContain(key);
        expect("error" in res && res.error).not.toContain(bad);
      }
    }
    for (const bad of ["TRUE", "1", "yes", "secret-flag"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, TRIAL_ALLOW_AGENT_KEYS: bad });
      expect("error" in res && res.error).toContain("TRIAL_ALLOW_AGENT_KEYS");
      expect("error" in res && res.error).not.toContain(bad);
    }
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

describe("the operator secret floor", () => {
  it("equals the length below which the route treats the secret as unset", () => {
    expect(MIN_OPS_API_SECRET_LENGTH).toBe(MIN_OPS_SECRET_LENGTH);
    expect(MIN_ADMIN_KIT_SECRET_LENGTH).toBe(KIT_MINIMUM);
  });
});

describe("buildProdEnvPlan: the auth proxy secret", () => {
  it("writes it, keeps the deployment value when unset, and refuses a short one unprinted", () => {
    expect(MIN_AUTH_PROXY_SECRET_LENGTH).toBe(PROXY_MINIMUM);
    const secret = "p".repeat(32);
    const set = buildProdEnvPlan({ ...BASE_ENV, AUTH_PROXY_SECRET: secret });
    expect("desired" in set && set.desired.get("AUTH_PROXY_SECRET")).toBe(secret);
    const unset = buildProdEnvPlan(BASE_ENV);
    expect("desired" in unset && unset.desired.has("AUTH_PROXY_SECRET")).toBe(false);
    expect("notices" in unset && unset.notices.join(" ")).toContain("AUTH_PROXY_SECRET");
    const short = buildProdEnvPlan({ ...BASE_ENV, AUTH_PROXY_SECRET: "too-short" });
    expect("error" in short && short.error).toContain("AUTH_PROXY_SECRET");
    expect("error" in short && short.error).not.toContain("too-short");
  });
});

describe("buildProdEnvPlan: the invite-only sign-up gate", () => {
  it("writes the operator waitlist settings before the secret that turns it on", () => {
    const values = {
      ADMIN_KIT_SECRET: "k".repeat(32),
      ADMIN_KIT_ACCESS_ISSUER: "https://team.example.com",
      ADMIN_KIT_ACCESS_AUDIENCE: "aud",
      ADMIN_KIT_OPERATOR_EMAILS: "ops@example.com",
      ADMIN_KIT_TURNSTILE_SECRET: "turnstile",
      ADMIN_KIT_APPROVAL_WEBHOOK_URL: "https://hooks.example.com/approved",
      ADMIN_KIT_APPROVAL_WEBHOOK_SECRET: "w".repeat(32),
    };
    const res = buildProdEnvPlan({ ...BASE_ENV, ...values });
    if (!("desired" in res)) throw new Error(res.error);
    const written = [...res.desired].filter(([name]) => name.startsWith("ADMIN_KIT_"));
    expect(Object.fromEntries(written)).toEqual(values);
    expect(written.at(-1)?.[0]).toBe("ADMIN_KIT_SECRET");

    const unset = buildProdEnvPlan(BASE_ENV);
    if (!("desired" in unset)) throw new Error(unset.error);
    expect([...unset.desired.keys()].some((name) => name.startsWith("ADMIN_KIT_"))).toBe(false);
    expect(unset.notices.join(" ")).not.toContain("ADMIN_KIT_SECRET");
    const half = buildProdEnvPlan({ ...BASE_ENV, ADMIN_KIT_OPERATOR_EMAILS: "ops@example.com" });
    expect("notices" in half && half.notices.join(" ")).toContain("ADMIN_KIT_SECRET is not set");
  });

  it("refuses a broken operator waitlist setting without printing it", () => {
    const secret = "w".repeat(32);
    const url = "https://hooks.example.com/approved";
    const cases: Record<string, string>[] = [
      { ADMIN_KIT_SECRET: "too-short" },
      { ADMIN_KIT_APPROVAL_WEBHOOK_URL: url, ADMIN_KIT_APPROVAL_WEBHOOK_SECRET: "too-short" },
      { ADMIN_KIT_APPROVAL_WEBHOOK_URL: url },
      { ADMIN_KIT_APPROVAL_WEBHOOK_SECRET: secret },
      {
        ADMIN_KIT_APPROVAL_WEBHOOK_URL: "http://hooks.example.com",
        ADMIN_KIT_APPROVAL_WEBHOOK_SECRET: secret,
      },
      { ADMIN_KIT_ACCESS_ISSUER: "http://team.example.com" },
      { ADMIN_KIT_ACCESS_ISSUER: "https://team.example.com/path" },
    ];
    for (const env of cases) {
      const res = buildProdEnvPlan({ ...BASE_ENV, ...env });
      const error = "error" in res ? res.error : "";
      expect(error, JSON.stringify(env)).toContain("ADMIN_KIT_");
      for (const value of Object.values(env)) expect(error).not.toContain(value);
    }
  });

  it("leaves SIGNUP_INVITE_ONLY and OPS_API_SECRET untouched when unset, with a notice for each", () => {
    const res = buildProdEnvPlan(BASE_ENV);
    expect("desired" in res && res.desired.has("SIGNUP_INVITE_ONLY")).toBe(false);
    expect("desired" in res && res.desired.has("OPS_API_SECRET")).toBe(false);
    const notices = "notices" in res ? res.notices.join(" ") : "";
    expect(notices).toContain("SIGNUP_INVITE_ONLY is not set");
    expect(notices).toContain("OPS_API_SECRET is not set");
  });

  it("writes the secret first and the gate last, so approvals are possible before sign-up closes", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      SIGNUP_INVITE_ONLY: " true ",
      OPS_API_SECRET: `  ${OPS_SECRET}  `,
    });
    if (!("desired" in res)) throw new Error(res.error);
    const keys = [...res.desired.keys()];
    expect(res.desired.get("OPS_API_SECRET")).toBe(OPS_SECRET);
    expect(res.desired.get("SIGNUP_INVITE_ONLY")).toBe("true");
    expect(keys.indexOf("OPS_API_SECRET")).toBeLessThan(keys.indexOf("SIGNUP_INVITE_ONLY"));
    expect(res.notices.join(" ")).not.toContain("SIGNUP_INVITE_ONLY is not set");
  });

  it("writes an explicit false so a deploy can reopen sign-up on purpose", () => {
    const res = buildProdEnvPlan({ ...BASE_ENV, SIGNUP_INVITE_ONLY: "false" });
    expect("desired" in res && res.desired.get("SIGNUP_INVITE_ONLY")).toBe("false");
  });

  it("refuses every SIGNUP_INVITE_ONLY value that is not true or false", () => {
    for (const bad of ["yes", "TRUE", "1", "on", "enabled"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, SIGNUP_INVITE_ONLY: bad });
      expect("error" in res && res.error).toContain("SIGNUP_INVITE_ONLY");
      expect("error" in res && res.error).not.toContain(bad);
    }
  });

  it("warns when the gate closes with no operator secret set in the same run", () => {
    const closed = buildProdEnvPlan({ ...BASE_ENV, SIGNUP_INVITE_ONLY: "true" });
    expect("notices" in closed && closed.notices.join("\n")).toContain("nobody can approve");
    const both = buildProdEnvPlan({
      ...BASE_ENV,
      SIGNUP_INVITE_ONLY: "true",
      OPS_API_SECRET: OPS_SECRET,
    });
    expect("notices" in both && both.notices.join("\n")).not.toContain("nobody can approve");
    const open = buildProdEnvPlan({ ...BASE_ENV, SIGNUP_INVITE_ONLY: "false" });
    expect("notices" in open && open.notices.join("\n")).not.toContain("nobody can approve");
  });

  it("refuses a short OPS_API_SECRET without printing it", () => {
    for (const short of ["x", "y".repeat(31)]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, OPS_API_SECRET: short });
      expect("error" in res && res.error).toContain("OPS_API_SECRET must be at least 32");
      expect("error" in res && res.error).not.toContain(short);
    }
    const ok = buildProdEnvPlan({ ...BASE_ENV, OPS_API_SECRET: "z".repeat(32) });
    expect("desired" in ok && ok.desired.has("OPS_API_SECRET")).toBe(true);
  });

  it("validates OPS_API_SECRET_PREVIOUS at the same floor and schedules its removal when unset", () => {
    const previous = "ops-previous-value-that-is-long-enough-123";
    for (const short of ["x", "y".repeat(31)]) {
      const res = buildProdEnvPlan({
        ...BASE_ENV,
        OPS_API_SECRET: OPS_SECRET,
        OPS_API_SECRET_PREVIOUS: short,
      });
      expect("error" in res && res.error).toContain("OPS_API_SECRET_PREVIOUS");
      if ("error" in res) expect(res.error).not.toContain(short);
    }
    const ok = buildProdEnvPlan({
      ...BASE_ENV,
      OPS_API_SECRET: OPS_SECRET,
      OPS_API_SECRET_PREVIOUS: `  ${previous}  `,
    });
    if (!("desired" in ok)) throw new Error(ok.error);
    expect(ok.desired.get("OPS_API_SECRET_PREVIOUS")).toBe(previous);
    expect(ok.remove).not.toContain("OPS_API_SECRET_PREVIOUS");

    for (const value of [undefined, "", "   "]) {
      const res = buildProdEnvPlan({
        ...BASE_ENV,
        OPS_API_SECRET: OPS_SECRET,
        OPS_API_SECRET_PREVIOUS: value,
      });
      if (!("desired" in res)) throw new Error(res.error);
      expect(res.remove).toEqual(["OPS_API_SECRET_PREVIOUS"]);
      expect(res.desired.get("OPS_API_SECRET")).toBe(OPS_SECRET);
    }
  });

  it("syncs OPS_REQUIRE_OPERATOR strictly and keeps the deployment value when unset", () => {
    for (const bad of ["yes", "TRUE", "1"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, OPS_REQUIRE_OPERATOR: bad });
      expect("error" in res && res.error).toContain("OPS_REQUIRE_OPERATOR");
      if ("error" in res) expect(res.error).not.toContain(bad);
    }
    const unset = buildProdEnvPlan(BASE_ENV);
    if (!("desired" in unset)) throw new Error(unset.error);
    expect(unset.desired.has("OPS_REQUIRE_OPERATOR")).toBe(false);
    expect(unset.notices.join("\n")).toContain("OPS_REQUIRE_OPERATOR is not set");
    for (const value of ["true", "false"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, OPS_REQUIRE_OPERATOR: ` ${value} ` });
      expect("desired" in res && res.desired.get("OPS_REQUIRE_OPERATOR")).toBe(value);
    }
  });

  it("passes the secret to Convex through stdin only and never logs it", () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const convex: Runner = (args, options): RunResult => {
      calls.push({ args, stdin: options?.stdin });
      if (args[1] === "get") return { exitCode: 1, stdout: "", stderr: "not found" };
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: { ...BASE_ENV, SIGNUP_INVITE_ONLY: "true", OPS_API_SECRET: OPS_SECRET },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(0);
    const setCall = calls.find((c) => c.args[1] === "set" && c.args[2] === "OPS_API_SECRET");
    expect(setCall).toEqual({ args: ["env", "set", "OPS_API_SECRET"], stdin: OPS_SECRET });
    expect(calls.some((c) => c.args.some((arg) => arg.includes(OPS_SECRET)))).toBe(false);
    expect(logs.join("\n")).not.toContain(OPS_SECRET);
  });
});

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

describe("buildProdEnvPlan: deployment identity variables", () => {
  const SITE = "https://happy-otter-123.convex.site";

  it("leaves RUMIK_INSTANCE_NAME, RUMIK_INSTANCE_MODE and RUMIK_INSTANCE_LOGO_URL untouched when unset, with a notice for each", () => {
    const res = buildProdEnvPlan(BASE_ENV);
    if (!("desired" in res)) throw new Error(res.error);
    expect(res.desired.has("RUMIK_INSTANCE_NAME")).toBe(false);
    expect(res.desired.has("RUMIK_INSTANCE_MODE")).toBe(false);
    expect(res.desired.has("RUMIK_INSTANCE_LOGO_URL")).toBe(false);
    const notices = res.notices.join("\n");
    expect(notices).toContain("RUMIK_INSTANCE_NAME is not set");
    expect(notices).toContain("RUMIK_INSTANCE_MODE is not set");
    expect(notices).toContain("RUMIK_INSTANCE_LOGO_URL is not set");
  });

  it("writes trimmed valid identity variables, including a same-origin logo URL", () => {
    const relative = buildProdEnvPlan({
      ...BASE_ENV,
      RUMIK_INSTANCE_NAME: "  Acme  ",
      RUMIK_INSTANCE_MODE: " cloud ",
      RUMIK_INSTANCE_LOGO_URL: " /brand/logo.png ",
      CONVEX_SITE_URL: SITE,
    });
    if (!("desired" in relative)) throw new Error(relative.error);
    expect(relative.desired.get("RUMIK_INSTANCE_NAME")).toBe("Acme");
    expect(relative.desired.get("RUMIK_INSTANCE_MODE")).toBe("cloud");
    expect(relative.desired.get("RUMIK_INSTANCE_LOGO_URL")).toBe("/brand/logo.png");

    const absolute = buildProdEnvPlan({
      ...BASE_ENV,
      RUMIK_INSTANCE_MODE: "self-hosted",
      RUMIK_INSTANCE_LOGO_URL: `${SITE}/brand/logo.png`,
      VITE_CONVEX_SITE_URL: SITE,
    });
    if (!("desired" in absolute)) throw new Error(absolute.error);
    expect(absolute.desired.get("RUMIK_INSTANCE_MODE")).toBe("self-hosted");
    expect(absolute.desired.get("RUMIK_INSTANCE_LOGO_URL")).toBe(`${SITE}/brand/logo.png`);
  });

  it("accepts a relative logo path without a site origin, but refuses an absolute one it cannot check", () => {
    const relative = buildProdEnvPlan({ ...BASE_ENV, RUMIK_INSTANCE_LOGO_URL: "/logo.png" });
    expect("desired" in relative && relative.desired.get("RUMIK_INSTANCE_LOGO_URL")).toBe(
      "/logo.png",
    );
    const absolute = buildProdEnvPlan({
      ...BASE_ENV,
      RUMIK_INSTANCE_LOGO_URL: `${SITE}/logo.png`,
    });
    expect("error" in absolute && absolute.error).toContain("RUMIK_INSTANCE_LOGO_URL");
  });

  it("treats blank values, as GitHub Actions passes for unset variables, like unset", () => {
    for (const blank of ["", "   "]) {
      const res = buildProdEnvPlan({
        ...BASE_ENV,
        RUMIK_INSTANCE_NAME: blank,
        RUMIK_INSTANCE_MODE: blank,
        RUMIK_INSTANCE_LOGO_URL: blank,
      });
      if (!("desired" in res)) throw new Error(res.error);
      expect(res.desired.has("RUMIK_INSTANCE_NAME")).toBe(false);
      expect(res.desired.has("RUMIK_INSTANCE_MODE")).toBe(false);
      expect(res.desired.has("RUMIK_INSTANCE_LOGO_URL")).toBe(false);
      const notices = res.notices.join("\n");
      expect(notices).toContain("RUMIK_INSTANCE_NAME is not set");
      expect(notices).toContain("RUMIK_INSTANCE_MODE is not set");
      expect(notices).toContain("RUMIK_INSTANCE_LOGO_URL is not set");
    }
  });

  it("refuses invalid instance names fail-closed without echoing them", () => {
    for (const bad of ["x".repeat(81), "Ac\u0000me", "Ac\u001fme"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, RUMIK_INSTANCE_NAME: bad });
      expect("error" in res && res.error).toContain("RUMIK_INSTANCE_NAME");
      expect("error" in res && res.error).not.toContain(bad);
    }
  });

  it("refuses every instance mode that is not cloud or self-hosted", () => {
    for (const bad of ["Cloud", "cloudy", "selfhosted", "true"]) {
      const res = buildProdEnvPlan({ ...BASE_ENV, RUMIK_INSTANCE_MODE: bad });
      expect("error" in res && res.error).toContain("RUMIK_INSTANCE_MODE");
      expect("error" in res && res.error).not.toContain(bad);
    }
  });

  it("refuses an invalid, cross-origin or credentialed logo URL", () => {
    for (const bad of [
      "https://tracker.example/pixel.png",
      `https://user:pass@happy-otter-123.convex.site/logo.png`,
      "http://happy-otter-123.convex.site/logo.png",
      "/brand/\u0000logo.png",
    ]) {
      const res = buildProdEnvPlan({
        ...BASE_ENV,
        RUMIK_INSTANCE_LOGO_URL: bad,
        CONVEX_SITE_URL: SITE,
      });
      expect("error" in res && res.error).toContain("RUMIK_INSTANCE_LOGO_URL");
      expect("error" in res && res.error).not.toContain(bad);
    }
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
    const remote = new Map<string, string>([["SITE_URL", "https://rumik.dev"]]);
    const convex: Runner = (args, options): RunResult => {
      calls.push({ args, stdin: options?.stdin });
      if (args[0] === "env" && args[1] === "list") {
        return { exitCode: 0, stdout: `${[...remote.keys()].join("\n")}\n`, stderr: "" };
      }
      if (args[0] === "env" && args[1] === "get") {
        const val = remote.get(args[2]!);
        return val !== undefined
          ? { exitCode: 0, stdout: `${val}\n`, stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "not found" };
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
    const removals: string[] = [];
    const calls: { args: string[]; stdin?: string }[] = [];
    const convex: Runner = (args, options): RunResult => {
      calls.push({ args, stdin: options?.stdin });
      if (args[1] === "list") {
        return { exitCode: 0, stdout: [...remote.keys()].join("\n") + "\n", stderr: "" };
      }
      if (args[1] === "get") {
        const val = remote.get(args[2]!);
        return val !== undefined
          ? { exitCode: 0, stdout: `${val}\n`, stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "not found" };
      }
      if (args[1] === "set") {
        sets.push(args[2]!);
        remote.set(args[2]!, options?.stdin ?? "");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (args[1] === "remove") {
        removals.push(args[2]!);
        remote.delete(args[2]!);
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };
    return { convex, sets, removals, calls };
  }

  const AUTH_SECRET = BASE_ENV.BETTER_AUTH_SECRET;
  const VERSION_2 = `2:${"b".repeat(MIN_OPS_API_SECRET_LENGTH)}`;
  const VERSION_3 = `3:${"c".repeat(MIN_OPS_API_SECRET_LENGTH)}`;

  function runSync(remote: Map<string, string>, processEnv: Record<string, string>) {
    const fake = fakeConvex(remote);
    const logs: string[] = [];
    const code = syncProd({
      convex: fake.convex,
      processEnv: { ...BASE_ENV, ...processEnv },
      log: (line) => logs.push(line),
    });
    return { ...fake, code, logs: logs.join("\n") };
  }

  it("adds BETTER_AUTH_SECRETS through stdin and leaves BETTER_AUTH_SECRET alone", () => {
    const remote = new Map([["BETTER_AUTH_SECRET", AUTH_SECRET]]);
    const { code, sets, calls, logs } = runSync(remote, { BETTER_AUTH_SECRETS: VERSION_2 });
    expect(code).toBe(0);
    expect(remote.get("BETTER_AUTH_SECRETS")).toBe(VERSION_2);
    expect(sets).not.toContain("BETTER_AUTH_SECRET");
    expect(calls.find((c) => c.args[1] === "set" && c.args[2] === "BETTER_AUTH_SECRETS")).toEqual({
      args: ["env", "set", "BETTER_AUTH_SECRETS"],
      stdin: VERSION_2,
    });
    expect(logs).not.toContain("b".repeat(MIN_OPS_API_SECRET_LENGTH));
  });

  it("keeps BETTER_AUTH_SECRETS on the deployment when the variable is unset", () => {
    const remote = new Map([
      ["BETTER_AUTH_SECRET", AUTH_SECRET],
      ["BETTER_AUTH_SECRETS", VERSION_2],
    ]);
    const { code, removals } = runSync(remote, {});
    expect(code).toBe(0);
    expect(remote.get("BETTER_AUTH_SECRETS")).toBe(VERSION_2);
    expect(removals).not.toContain("BETTER_AUTH_SECRETS");
  });

  it("accepts a newer version placed before the ones already there", () => {
    const remote = new Map([
      ["BETTER_AUTH_SECRET", AUTH_SECRET],
      ["BETTER_AUTH_SECRETS", VERSION_2],
    ]);
    const { code } = runSync(remote, { BETTER_AUTH_SECRETS: `${VERSION_3},${VERSION_2}` });
    expect(code).toBe(0);
    expect(remote.get("BETTER_AUTH_SECRETS")).toBe(`${VERSION_3},${VERSION_2}`);
  });

  it.each([
    ["drops a version", VERSION_3],
    ["changes the value of a version", `${VERSION_3},2:${"d".repeat(40)}`],
  ])("writes nothing when BETTER_AUTH_SECRETS %s", (_case, next) => {
    const remote = new Map([
      ["BETTER_AUTH_SECRET", AUTH_SECRET],
      ["BETTER_AUTH_SECRETS", VERSION_2],
    ]);
    const { code, sets, logs } = runSync(remote, { BETTER_AUTH_SECRETS: next });
    expect(code).toBe(1);
    expect(sets).toEqual([]);
    expect(logs).toContain("version 2");
    expect(logs).not.toContain("b".repeat(MIN_OPS_API_SECRET_LENGTH));
  });

  it.each([
    ["a short value set by hand", "1:short-hand-set-value"],
    ["a short value beside a good one", `${VERSION_2},1:short-hand-set-value`],
    ["an entry without a version", "hand-set-value-without-a-version"],
  ])("writes nothing when the deployment holds %s that the change loses", (_case, current) => {
    const remote = new Map([
      ["BETTER_AUTH_SECRET", AUTH_SECRET],
      ["BETTER_AUTH_SECRETS", current],
    ]);
    const { code, sets, logs } = runSync(remote, { BETTER_AUTH_SECRETS: VERSION_3 });
    expect(code).toBe(1);
    expect(sets).toEqual([]);
    expect(logs).toContain("BETTER_AUTH_SECRETS");
    expect(logs).not.toContain("hand-set-value");
  });

  it("keeps a short older version that is already on the deployment", () => {
    const current = `${VERSION_2},1:short-hand-set-value`;
    const remote = new Map([
      ["BETTER_AUTH_SECRET", AUTH_SECRET],
      ["BETTER_AUTH_SECRETS", current],
    ]);
    const { code } = runSync(remote, { BETTER_AUTH_SECRETS: `${VERSION_3},${current}` });
    expect(code).toBe(0);
    expect(remote.get("BETTER_AUTH_SECRETS")).toBe(`${VERSION_3},${current}`);
  });

  it.each([
    ["nothing", undefined],
    ["a newer version", VERSION_2],
  ])("writes no new short older version when the deployment holds %s", (_case, current) => {
    const remote = new Map([["BETTER_AUTH_SECRET", AUTH_SECRET]]);
    if (current) remote.set("BETTER_AUTH_SECRETS", current);
    const { code, sets, logs } = runSync(remote, {
      BETTER_AUTH_SECRETS: `${VERSION_3},${VERSION_2},1:new-short-value`,
    });
    expect(code).toBe(1);
    expect(sets).toEqual([]);
    expect(logs).toContain("version 1");
    expect(logs).not.toContain("new-short-value");
  });

  it("refuses BETTER_AUTH_SECRETS whose first entry is not the highest version", () => {
    const res = buildProdEnvPlan({
      ...BASE_ENV,
      BETTER_AUTH_SECRETS: `${VERSION_2},${VERSION_3}`,
    });
    expect("error" in res && res.error).toContain("highest version");
  });

  it("writes nothing when BETTER_AUTH_SECRET differs from the one on the deployment", () => {
    const remote = new Map([["BETTER_AUTH_SECRET", "the-secret-already-on-the-deployment"]]);
    const { code, sets, logs } = runSync(remote, {});
    expect(code).toBe(1);
    expect(sets).toEqual([]);
    expect(logs).toContain("BETTER_AUTH_SECRETS");
    expect(logs).not.toContain("the-secret-already-on-the-deployment");
    expect(logs).not.toContain(AUTH_SECRET);
  });

  it.each([
    ["no version", "a".repeat(40)],
    ["a version that is not a number", `two:${"a".repeat(40)}`],
    ["a short value", "2:short-value"],
    ["a repeated version", `${VERSION_2},${VERSION_2}`],
    ["an empty entry", `${VERSION_2},`],
  ])("refuses BETTER_AUTH_SECRETS with %s without printing it", (_case, value) => {
    const res = buildProdEnvPlan({ ...BASE_ENV, BETTER_AUTH_SECRETS: value });
    expect("error" in res && res.error).toContain("BETTER_AUTH_SECRETS");
    expect("error" in res && res.error).not.toContain("a".repeat(40));
    expect("error" in res && res.error).not.toContain("short-value");
  });

  it("fails closed when env list fails before removing OPS_API_SECRET_PREVIOUS", () => {
    const previous = "ops-previous-value-that-is-long-enough-123";
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", OPS_SECRET],
      ["OPS_API_SECRET_PREVIOUS", previous],
    ]);
    const { convex, removals } = fakeConvex(remote);
    const failing: Runner = (args, options) =>
      args[1] === "list" ? { exitCode: 1, stdout: "", stderr: "offline" } : convex(args, options);
    const logs: string[] = [];
    const code = syncProd({
      convex: failing,
      processEnv: { ...BASE_ENV, OPS_API_SECRET: OPS_SECRET },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("env list failed");
    expect(remote.has("OPS_API_SECRET_PREVIOUS")).toBe(true);
    expect(removals).toEqual([]);
  });

  it("does not remove OPS_API_SECRET_PREVIOUS when it is absent from the deployment", () => {
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", OPS_SECRET],
    ]);
    const { convex, removals } = fakeConvex(remote);
    const code = syncProd({
      convex,
      processEnv: { ...BASE_ENV, OPS_API_SECRET: OPS_SECRET },
      log: () => {},
    });
    expect(code).toBe(0);
    expect(removals).toEqual([]);
  });

  it("writes OPS_API_SECRET_PREVIOUS before OPS_API_SECRET and keeps the old secret when the second write fails", () => {
    const oldCurrent = "ops-old-current-value-long-enough-123";
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", oldCurrent],
    ]);
    const { convex, sets } = fakeConvex(remote);
    const rotated = syncProd({
      convex,
      processEnv: {
        ...BASE_ENV,
        OPS_API_SECRET: OPS_SECRET,
        OPS_API_SECRET_PREVIOUS: oldCurrent,
      },
      log: () => {},
    });
    expect(rotated).toBe(0);
    expect(sets.indexOf("OPS_API_SECRET_PREVIOUS")).toBeGreaterThanOrEqual(0);
    expect(sets.indexOf("OPS_API_SECRET_PREVIOUS")).toBeLessThan(sets.indexOf("OPS_API_SECRET"));

    const failingRemote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", oldCurrent],
    ]);
    const fake = fakeConvex(failingRemote);
    const failing: Runner = (args, options) =>
      args[1] === "set" && args[2] === "OPS_API_SECRET"
        ? { exitCode: 1, stdout: "", stderr: "boom" }
        : fake.convex(args, options);
    const failed = syncProd({
      convex: failing,
      processEnv: {
        ...BASE_ENV,
        OPS_API_SECRET: OPS_SECRET,
        OPS_API_SECRET_PREVIOUS: oldCurrent,
      },
      log: () => {},
    });
    expect(failed).toBe(1);
    expect(failingRemote.get("OPS_API_SECRET_PREVIOUS")).toBe(oldCurrent);
    expect(failingRemote.get("OPS_API_SECRET")).toBe(oldCurrent);
  });

  it("never passes OPS_API_SECRET_PREVIOUS in CLI arguments", () => {
    const previous = "ops-previous-value-that-is-long-enough-123";
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", OPS_SECRET],
    ]);
    const { convex, calls } = fakeConvex(remote);
    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: {
        ...BASE_ENV,
        OPS_API_SECRET: OPS_SECRET,
        OPS_API_SECRET_PREVIOUS: previous,
      },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(0);
    expect(calls.some((call) => call.args.some((arg) => arg.includes(previous)))).toBe(false);
    expect(
      calls.find((call) => call.args[1] === "set" && call.args[2] === "OPS_API_SECRET_PREVIOUS")
        ?.stdin,
    ).toBe(previous);
    expect(logs.join("\n")).not.toContain(previous);
  });

  it("removes OPS_API_SECRET_PREVIOUS when unset and keeps the current secret", () => {
    const previous = "ops-previous-value-that-is-long-enough-123";
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", OPS_SECRET],
      ["OPS_API_SECRET_PREVIOUS", previous],
    ]);
    const { convex, removals } = fakeConvex(remote);
    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: { ...BASE_ENV, OPS_API_SECRET: OPS_SECRET },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(0);
    expect(remote.has("OPS_API_SECRET_PREVIOUS")).toBe(false);
    expect(remote.get("OPS_API_SECRET")).toBe(OPS_SECRET);
    expect(removals).toEqual(["OPS_API_SECRET_PREVIOUS"]);
    expect(logs.join("\n")).toContain("OPS_API_SECRET_PREVIOUS");
    expect(logs.join("\n")).not.toContain(previous);
  });

  it("sets OPS_API_SECRET_PREVIOUS through stdin when provided", () => {
    const previous = "ops-previous-value-that-is-long-enough-123";
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
      ["ATTACHMENT_STORE", "convex"],
      ["OPS_API_SECRET", OPS_SECRET],
    ]);
    const { convex, removals } = fakeConvex(remote);
    const logs: string[] = [];
    const code = syncProd({
      convex,
      processEnv: {
        ...BASE_ENV,
        OPS_API_SECRET: OPS_SECRET,
        OPS_API_SECRET_PREVIOUS: previous,
      },
      log: (line) => logs.push(line),
    });
    expect(code).toBe(0);
    expect(remote.get("OPS_API_SECRET_PREVIOUS")).toBe(previous);
    expect(removals).toEqual([]);
    expect(logs.join("\n")).not.toContain(previous);
  });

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
      ["TRIAL_SANDBOX_MODE", "false"],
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

  it("stops before TRIAL_SANDBOX_MODE when a trial cap write fails, and skips unchanged trial vars", () => {
    const remote = new Map<string, string>([
      ["SITE_URL", "https://rumik.dev"],
      ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
      ["EMAIL_PROVIDER", "none"],
      ["TRIAL_SANDBOX_MODE", "false"],
    ]);
    const { convex, sets } = fakeConvex(remote);
    const failing: Runner = (args, options) =>
      args[1] === "set" && args[2] === "TRIAL_ALLOW_AGENT_KEYS"
        ? { exitCode: 1, stdout: "", stderr: "boom" }
        : convex(args, options);

    const failedCode = syncProd({
      convex: failing,
      processEnv: { ...BASE_ENV, TRIAL_SANDBOX_MODE: "true" },
      log: () => {},
    });
    expect(failedCode).toBe(1);
    expect(sets).not.toContain("TRIAL_SANDBOX_MODE");

    const ok = fakeConvex(
      new Map<string, string>([
        ["SITE_URL", "https://rumik.dev"],
        ["BETTER_AUTH_SECRET", "super-secret-auth-key"],
        ["EMAIL_PROVIDER", "none"],
        ["GITHUB_APP_MANIFEST_SETUP_ENABLED", "false"],
        ["ATTACHMENT_STORE", "convex"],
        ["TRIAL_SANDBOX_MODE", "false"],
      ]),
    );
    expect(
      syncProd({
        convex: ok.convex,
        processEnv: {
          ...BASE_ENV,
          TRIAL_SANDBOX_MODE: "true",
          TRIAL_MAX_ISSUES_PER_WORKSPACE: "250",
        },
        log: () => {},
      }),
    ).toBe(0);
    expect(ok.sets).toEqual([
      "TRIAL_MAX_WORKSPACES",
      "TRIAL_MAX_MEMBERS_PER_WORKSPACE",
      "TRIAL_MAX_TEAMS_PER_WORKSPACE",
      "TRIAL_MAX_ISSUES_PER_WORKSPACE",
      "TRIAL_MAX_DOCS_PER_WORKSPACE",
      "TRIAL_ALLOW_AGENT_KEYS",
      "TRIAL_SANDBOX_MODE",
    ]);

    // Second run is a no-op (idempotent).
    ok.sets.length = 0;
    expect(
      syncProd({
        convex: ok.convex,
        processEnv: {
          ...BASE_ENV,
          TRIAL_SANDBOX_MODE: "true",
          TRIAL_MAX_ISSUES_PER_WORKSPACE: "250",
        },
        log: () => {},
      }),
    ).toBe(0);
    expect(ok.sets).toEqual([]);
  });
});
