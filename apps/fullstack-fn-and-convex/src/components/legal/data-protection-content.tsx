import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { LegalPageShell, legalStyles } from "./legal-page-shell";

// Each sentence must match the code: docs/features/workspace-and-teams.md, "Data protection page".

function Topic({ title, facts, limits }: { title: string; facts: ReactNode; limits: ReactNode }) {
  return (
    <section {...stylex.props(legalStyles.section)}>
      <h2 {...stylex.props(legalStyles.h2)}>{title}</h2>
      <ul {...stylex.props(legalStyles.list)}>{facts}</ul>
      <h3 {...stylex.props(legalStyles.h3)}>Limits</h3>
      <ul {...stylex.props(legalStyles.list)}>{limits}</ul>
    </section>
  );
}

export function DataProtectionContent() {
  return (
    <LegalPageShell
      title="How your data is protected"
      lead="What protects your data on Rumik Cloud, our hosted service, in plain words, and where that protection stops. If you host Rumik yourself, whoever runs your server controls it. This page describes how the service works today. It is not a warranty; the Terms of Service apply."
      lastUpdated="January 2027"
      current="data-protection"
    >
      <Topic
        title="Signing in"
        facts={
          <>
            <li>
              With an email and password, you verify your email address before you can sign in. With
              Google, Google gives us a verified address.
            </li>
            <li>Resetting your password ends your existing sign-ins.</li>
            <li>
              You can turn on two-step sign-in, which asks for a code from an authenticator app (or
              a recovery code) after your password.
            </li>
            <li>
              The server limits how often someone can try to create an account with a password, sign
              in with a password or enter a two-step code.
            </li>
          </>
        }
        limits={
          <>
            <li>
              After a password reset, a device that was signed in can keep reaching the server for
              up to 15 minutes. Agent keys are not affected by the reset.
            </li>
            <li>
              A reset does not remove copies already stored on a device. The desktop app can show
              its copy without a connection for as long as that device stays offline.
            </li>
            <li>
              Signing in with Google does not ask for a two-step code, even if your account has
              two-step sign-in on.
            </li>
          </>
        }
      />

      <Topic
        title="Workspaces, agent keys and files"
        facts={
          <>
            <li>
              When someone is removed or suspended from a workspace, the server refuses their
              requests to it and revokes their agent keys.
            </li>
            <li>
              For an AI agent key, the server stores a hash (a one-way fingerprint) and the first
              few characters, not the key itself.
            </li>
            <li>A new agent key expires after 90 days unless you choose otherwise.</li>
            <li>Attached files open through signed links that expire within 2 hours.</li>
          </>
        }
        limits={
          <>
            <li>
              Removing someone does not take back what they already have. Copies on their devices
              can stay there.
            </li>
            <li>Until a file link expires, anyone who has it can open the file.</li>
            <li>An agent key can be created with no expiry date.</li>
          </>
        }
      />

      <Topic
        title="In your browser"
        facts={
          <>
            <li>
              The web app tells your browser to keep using HTTPS, an encrypted connection, and does
              not let other sites show it inside a frame.
            </li>
            <li>
              Signing out from the workspace menu, once the sign-out goes through, erases the
              offline copy of your workspaces kept in that browser.
            </li>
          </>
        }
        limits={
          <li>
            The copy can stay if the sign-out does not go through, for example while you are
            offline, or if your session expires on its own. It can also stay for a while after a
            sign-out that did go through, for example while another tab of the app is open; the app
            tries again later.
          </li>
        }
      />

      <Topic
        title="On your computer"
        facts={
          <>
            <li>
              The desktop app keeps your sign-in session, and any AI provider key you add, in your
              operating system&apos;s keychain.
            </li>
            <li>Audio you record in the desktop app is not uploaded.</li>
            <li>
              The desktop app keeps a copy of your workspaces on your computer so you can work
              offline. If you turn it on, it also writes your documents there as text files.
            </li>
            <li>
              The AI tools on a note send its text to an AI service only when you press the button
              for it.
            </li>
            <li>
              On macOS and Linux, the Rumik command line tool refuses to read its key file if other
              users of the computer can read it.
            </li>
          </>
        }
        limits={
          <>
            <li>
              Transcripts are not audio: their text is part of your notes, which sync to the Rumik
              server.
            </li>
            <li>The command line tool does not make the key file check on Windows.</li>
            <li>
              Signing out of the desktop app keeps its copy of your workspaces. To delete that copy,
              choose &quot;Sign out and remove local data&quot;.
            </li>
          </>
        }
      />

      <Topic
        title="Records, deletion and upkeep"
        facts={
          <>
            <li>
              Workspace owners and admins have a security log in the web app, with changes such as
              roles, removals, invitations and agent keys. Entries are kept for 400 days.
            </li>
            <li>Issues and documents left in the Trash for 30 days are then deleted.</li>
            <li>
              A check runs every week for serious known security problems (rated high or critical)
              in the open source libraries Rumik uses.
            </li>
            <li>
              On request, we can export or delete your account, and a workspace when its owner asks.
              A person does this by hand; there is no button for it in the app.
            </li>
          </>
        }
        limits={
          <>
            <li>
              The security log records certain actions, not everything. Sign-ins and password resets
              do not appear in it.
            </li>
            <li>
              What you wrote in a workspace shared with others stays there after your account is
              deleted. An account that owns a workspace is deleted after that workspace gets a new
              owner or is deleted.
            </li>
            <li>
              A workspace export does not include the contents of attached files, private items,
              notes or unpublished drafts. Some related records, backups and copies on people&apos;s
              devices can remain after a deletion.
            </li>
            <li>The weekly check does not mean the libraries have no problems.</li>
          </>
        }
      />

      <section {...stylex.props(legalStyles.section)}>
        <h2 {...stylex.props(legalStyles.h2)}>More</h2>
        <p {...stylex.props(legalStyles.p)}>
          What we collect and how to ask for an export or deletion are in our{" "}
          <Link to="/privacy" {...stylex.props(legalStyles.link)}>
            Privacy Policy
          </Link>
          . Questions can go to{" "}
          <a href="mailto:contacto@niway.dev" {...stylex.props(legalStyles.link)}>
            contacto@niway.dev
          </a>
          .
        </p>
      </section>
    </LegalPageShell>
  );
}
