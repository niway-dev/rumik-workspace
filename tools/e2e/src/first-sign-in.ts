import { Member, Workspace } from "./member";

// Why it runs alone: docs/features/ci-and-release.md.
export default async function firstSignIn() {
  const member = await Member.signUp("First");
  await Workspace.create(member);
  await member.dispose();
}
