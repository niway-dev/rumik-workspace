/**
 * Password-reset delivery for Better Auth, kept out of `auth.ts` so it runs under plain Vitest.
 */
import {
  EMAIL_TEMPLATE_VALUES,
  createEmailService,
  describeEmailFailure,
  readEmailConfig,
} from "./email";

type Logger = Pick<Console, "log" | "error">;

/**
 * Sends the password-reset email and never throws. Better Auth only calls `sendResetPassword` for
 * an account that exists, and answers 200 for an unknown address, so a provider failure that
 * surfaced as a 500 (or a misconfiguration thrown by `readEmailConfig`) would tell a caller which
 * addresses have accounts. The failure is logged PII-redacted instead (recipient domain only), and
 * the user retries from the same neutral confirmation screen.
 */
export async function deliverResetPasswordEmail(
  input: { email: string; url: string },
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
  logger: Logger = console,
): Promise<boolean> {
  try {
    const config = readEmailConfig(env);
    if (config.provider === "none") {
      logger.log(`[auth] password reset link for ${input.email}: ${input.url}`);
      return true;
    }
    const result = await createEmailService(config, fetchImpl).sendEmail(
      EMAIL_TEMPLATE_VALUES.RESET_PASSWORD,
      input.email,
      { url: input.url, siteUrl: env.SITE_URL },
    );
    if (result.id) {
      logger.log(`[auth] sent password reset email via ${config.provider} (id=${result.id})`);
    }
    return true;
  } catch (err) {
    const { summary, fields } = describeEmailFailure(err);
    logger.error(`[auth] failed to send password reset email: ${summary}`, fields);
    return false;
  }
}
