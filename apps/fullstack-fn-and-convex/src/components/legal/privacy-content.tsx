import * as stylex from "@stylexjs/stylex";
import { LegalPageShell, legalStyles } from "./legal-page-shell";

const GITHUB_URL = "https://github.com/niway-dev/rumik-workspace";

export function PrivacyPolicyContent() {
  return (
    <LegalPageShell
      title="Privacy Policy"
      lead="How Rumik Cloud (rumik.dev) handles account, workspace, and authentication data — and how self-hosted deployments differ."
      lastUpdated="January 2027"
      current="privacy"
    >
      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>1. Scope: Rumik Cloud vs. Open-Source Core</h2>
        <p {...stylex.props(legalStyles.p)}>
          This Privacy Policy applies to the hosted{" "}
          <strong {...stylex.props(legalStyles.strong)}>Rumik Cloud</strong> service available at{" "}
          <code {...stylex.props(legalStyles.inlineCode)}>rumik.dev</code>, operated by Niway.
        </p>
        <p {...stylex.props(legalStyles.p)}>
          The Rumik workspace software is also published as open source under the AGPL-3.0 at{" "}
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(legalStyles.link)}
          >
            github.com/niway-dev/rumik-workspace
          </a>
          , except for the parts its README lists under another license. If you self-host Rumik or
          deploy it into your own Convex account, your organization controls that deployment and its
          data directly, and this policy does not govern your self-hosted instance.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>2. Data We Collect on Rumik Cloud</h2>
        <ul {...stylex.props(legalStyles.list)}>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Account and authentication data:</strong>{" "}
            your email address, display name, email verification status, and (when signing in with
            email and password) a salted cryptographic password hash.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Google OAuth profile data:</strong> if you
            choose &ldquo;Continue with Google,&rdquo; we receive only the basic identity scopes
            requested during Google OAuth sign-in (
            <code {...stylex.props(legalStyles.inlineCode)}>openid</code>,{" "}
            <code {...stylex.props(legalStyles.inlineCode)}>email</code>, and{" "}
            <code {...stylex.props(legalStyles.inlineCode)}>profile</code>) — specifically your
            verified email address, display name, and Google account identifier.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Workspace content:</strong> workspaces,
            teams, issues, comments, specs and documents, private drafts, member roles, invitations,
            personal preferences, and delegated AI agent configurations and leases created by you or
            your teammates.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Local-first client cache:</strong> the web
            app and Tauri desktop app store an on-device SQLite replica of the scopes you can access
            for instant reads and offline work. Signing out from the workspace menu ends your
            session and, in the web app, clears the offline copy of your workspaces kept in that
            browser.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>
              Essential cookies and operational logs:
            </strong>{" "}
            strictly necessary HTTP-only session cookies for authentication, plus minimal server
            error and rate-limit diagnostics needed to keep the service reliable and secure. We do
            not run third-party advertising trackers.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Error reports and product usage:</strong>{" "}
            when something fails in the web app we record the error, the kind of page it happened
            on, your browser and operating system, and your account identifier. We also record which
            kinds of pages are opened, and when an account or a workspace is created. We do not
            record your screen or what you type, we remove email addresses, links and quoted text
            from error messages, and we set no cookie for this. If your browser sends Global Privacy
            Control or Do Not Track, we receive only error reports, without your identifier.
          </li>
        </ul>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>3. How We Use Your Data (and Google User Data)</h2>
        <p {...stylex.props(legalStyles.p)}>
          We use the data above strictly to operate Rumik Cloud:
        </p>
        <ul {...stylex.props(legalStyles.list)}>
          <li>
            Authenticate your identity, verify your email address, and match workspace invitations
            issued to your email.
          </li>
          <li>
            Host, synchronize, and enforce server-authoritative workspace, team, and private-draft
            permissions across your web and desktop clients.
          </li>
          <li>
            Send transactional emails you or your workspace admins trigger (email verification,
            password reset, and workspace invitations).
          </li>
          <li>
            Enforce trial quotas, rate limits, and abuse prevention to protect service stability.
          </li>
        </ul>
        <p {...stylex.props(legalStyles.p)}>
          <strong {...stylex.props(legalStyles.strong)}>Google API Services Limited Use:</strong>{" "}
          Information received from Google OAuth is used solely to authenticate your Rumik Cloud
          account and display your name and email within workspaces you belong to. We never sell
          Google user data, never use it for advertising, and never use your workspace or Google
          data to train AI models.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>4. Infrastructure Subprocessors</h2>
        <p {...stylex.props(legalStyles.p)}>
          Rumik Cloud runs on a minimal set of infrastructure providers required to deliver the
          service:
        </p>
        <ul {...stylex.props(legalStyles.list)}>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Convex:</strong> real-time database,
            application backend, and Better Auth session storage.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Cloudflare:</strong> web application
            hosting, edge network, and optional transactional email delivery.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>Resend:</strong> transactional email
            delivery for account verification, password resets, and workspace invitations.
          </li>
          <li>
            <strong {...stylex.props(legalStyles.strong)}>PostHog:</strong> error reports and
            product usage of the web app.
          </li>
        </ul>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>5. Security and Access Controls</h2>
        <p {...stylex.props(legalStyles.p)}>
          Workspace, team, and private-draft boundaries are enforced on the server for every query
          and mutation. Invitation links use single-use tokens, and the invitation record stores
          only a SHA-256 hash of the token. When we email an invitation, the link, which contains
          the token, goes to our email provider, and the scheduled job that sends it holds the token
          until that job&apos;s record is cleared. Delegated AI agent keys are scoped to their
          delegating member and revoked immediately if that member is suspended or removed.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>6. Data Retention, Portability, and Deletion</h2>
        <p {...stylex.props(legalStyles.p)}>
          You retain ownership of your workspace data. On the Tauri desktop app, your synced
          documents mirror locally as Markdown files. To request an export or deletion of your Rumik
          Cloud account or workspace data, email{" "}
          <a href="mailto:contacto@niway.dev" {...stylex.props(legalStyles.link)}>
            contacto@niway.dev
          </a>{" "}
          from the verified email address associated with your account. We process export and
          deletion requests within 30 days, subject to any legal retention obligations.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>7. Contact and Changes</h2>
        <p {...stylex.props(legalStyles.p)}>
          If you have privacy questions or data requests regarding Rumik Cloud, contact us at{" "}
          <a href="mailto:contacto@niway.dev" {...stylex.props(legalStyles.link)}>
            contacto@niway.dev
          </a>
          . When we update this policy, we revise the date at the top of this page.
        </p>
      </section>
    </LegalPageShell>
  );
}
