import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { LegalPageShell, legalStyles } from "./legal-page-shell";

const GITHUB_URL = "https://github.com/niway-dev/rumik-workspace";

export function TermsOfServiceContent() {
  return (
    <LegalPageShell
      title="Terms of Service"
      lead="Terms governing your use of the hosted Rumik Cloud service (rumik.dev), alongside the AGPL-3.0 license for the open-source core."
      lastUpdated="December 2026"
      current="terms"
    >
      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>1. Hosted Service vs. Open-Source Software</h2>
        <p {...stylex.props(legalStyles.p)}>
          These Terms of Service govern your access to and use of{" "}
          <strong {...stylex.props(legalStyles.strong)}>Rumik Cloud</strong>, the managed web
          service hosted at <code {...stylex.props(legalStyles.inlineCode)}>rumik.dev</code> by
          Niway. By creating an account or accessing Rumik Cloud, you agree to these terms and our{" "}
          <Link to="/privacy" {...stylex.props(legalStyles.link)}>
            Privacy Policy
          </Link>
          .
        </p>
        <p {...stylex.props(legalStyles.p)}>
          The Rumik source code is independently licensed under the{" "}
          <a
            href={`${GITHUB_URL}/blob/main/LICENSE`}
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(legalStyles.link)}
          >
            GNU Affero General Public License v3.0
          </a>
          , except for the parts its README lists under another license. If you self-host Rumik or
          deploy it into your own Convex account, your use of the software is governed solely by
          those licenses and your own infrastructure providers&apos; terms.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>2. Accounts, Workspaces, and Delegated Agents</h2>
        <ul {...stylex.props(legalStyles.list)}>
          <li>
            You must provide a valid, verified email address (via email verification or Google
            OAuth) and keep your account credentials and API keys confidential.
          </li>
          <li>
            Workspace owners and admins are responsible for managing member invitations, roles, team
            access, and revoking access when teammates leave.
          </li>
          <li>
            When you create or delegate an AI agent key over{" "}
            <code {...stylex.props(legalStyles.inlineCode)}>/agent/v1</code>, actions performed with
            that key are attributed to your delegation and bounded by your workspace permissions.
          </li>
        </ul>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>3. Early Access, Trial Quotas, and Acceptable Use</h2>
        <p {...stylex.props(legalStyles.p)}>
          Rumik Cloud is currently provided in Early Access and may enforce trial sandbox quotas
          (such as workspace, member, issue, and document limits) and rate limits to protect service
          reliability. You agree not to:
        </p>
        <ul {...stylex.props(legalStyles.list)}>
          <li>
            Attempt to bypass authentication, scope isolation, rate limits, or trial sandbox quotas.
          </li>
          <li>
            Use Rumik Cloud or its invitation emails to send spam, phishing, malware, or unlawful
            content.
          </li>
          <li>Interfere with or degrade the availability of the service for other users.</li>
        </ul>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>4. Your Content and Ownership</h2>
        <p {...stylex.props(legalStyles.p)}>
          You retain full ownership of all issues, specifications, documents, comments, and other
          content you submit to Rumik Cloud. You grant Niway only the limited, revocable license
          necessary to store, synchronize, display, and transmit that content to authorized members
          and delegated agents of your workspace so the service can operate.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>
          5. Availability, Warranty Disclaimer, and Liability
        </h2>
        <p {...stylex.props(legalStyles.p)}>
          Rumik Cloud is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; during Early
          Access without warranties of any kind, whether express or implied, including implied
          warranties of merchantability, fitness for a particular purpose, or uninterrupted
          availability. To the maximum extent permitted by law, Niway is not liable for indirect,
          incidental, special, consequential, or punitive damages, or for loss of data or profits
          arising from your use of the hosted service.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>6. Suspension, Termination, and Portability</h2>
        <p {...stylex.props(legalStyles.p)}>
          You may stop using Rumik Cloud or migrate to a self-hosted deployment at any time. We may
          suspend or terminate access to Rumik Cloud if an account violates these terms, threatens
          service stability, or abuses invitation or API quotas.
        </p>
      </section>

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>7. Contact and Updates</h2>
        <p {...stylex.props(legalStyles.p)}>
          Questions about these Terms of Service can be sent to{" "}
          <a href="mailto:contacto@niway.dev" {...stylex.props(legalStyles.link)}>
            contacto@niway.dev
          </a>
          . We may update these terms as Rumik Cloud evolves and will reflect changes by updating
          the date at the top of this page.
        </p>
      </section>
    </LegalPageShell>
  );
}
