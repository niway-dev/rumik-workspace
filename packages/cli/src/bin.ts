#!/usr/bin/env node
import { homedir } from "node:os";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./main";
import { VERSION } from "./version";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const code = await run(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  homeDir: homedir(),
  stdout: { write: (chunk) => process.stdout.write(chunk), isTTY: process.stdout.isTTY === true },
  stderr: { write: (chunk) => process.stderr.write(chunk), isTTY: process.stderr.isTTY === true },
  readStdin,
  now: Date.now,
  version: VERSION,
  installed: fileURLToPath(import.meta.url).includes(`${sep}node_modules${sep}`),
});
process.exitCode = code;
