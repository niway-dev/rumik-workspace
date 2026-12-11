/**
 * `bun ../../scripts/require-env.ts <file>...`: stops a local `dev` command early when the dotenv
 * file it reads has not been generated. Without it a missing file is silent until the first read of
 * an undefined value. CI passes through: workflows inject their own environment.
 */
import { existsSync } from "node:fs";
import { basename } from "node:path";

if (import.meta.main) {
  if (process.env.CI) process.exit(0);
  const missing = process.argv.slice(2).filter((file) => !existsSync(file));
  if (missing.length > 0) {
    const app = `apps/${basename(process.cwd())}`;
    for (const file of missing) process.stderr.write(`error: ${app}/${file} is missing.\n`);
    process.stderr.write(
      [
        "",
        "       It is generated from Infisical dev and git-ignored; never hand-write it.",
        "       From the repository root run:",
        "",
        `         bun run env:pull --app=${app}`,
        "",
        "       or `bun run setup` on a new machine. If it fails with a login error, run",
        "       `infisical login` first.",
        "",
      ].join("\n"),
    );
    process.exit(1);
  }
}
