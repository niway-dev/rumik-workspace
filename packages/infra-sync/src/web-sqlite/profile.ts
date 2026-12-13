/** Who a replica belongs to: one member of one deployment, in one workspace. */
export type ReplicaProfile = { deploymentUrl: string; userId: string; workspaceId: string };

export type ProfileKeys = {
  /** `sha256(deploymentUrl + "\n" + userId)`, 24 hex characters. Names every folder of a member. */
  userHash: string;
  /** `sha256(workspaceId)`, 24 hex characters. */
  wsHash: string;
  profileKey: string;
};

/** Root of every replica folder in OPFS. */
export const OPFS_REPLICAS_ROOT = "rumik-replicas";
/** The auth channel every tab of the pre-OPFS build listens on. */
export const LEGACY_SIGN_OUT_CHANNEL = "rumik-outbox-sign-out";

async function sha256Hex24(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return hex.slice(0, 24);
}

export async function userHashOf(deploymentUrl: string, userId: string): Promise<string> {
  return sha256Hex24(`${deploymentUrl}\n${userId}`);
}

export async function workspaceHashOf(workspaceId: string): Promise<string> {
  return sha256Hex24(workspaceId);
}

export async function profileKeysOf(profile: ReplicaProfile): Promise<ProfileKeys> {
  const [userHash, wsHash] = await Promise.all([
    userHashOf(profile.deploymentUrl, profile.userId),
    workspaceHashOf(profile.workspaceId),
  ]);
  return { userHash, wsHash, profileKey: `${userHash}_${wsHash}` };
}

export const lockNameOf = (userHash: string, wsHash: string): string =>
  `rumik-sqlite:${userHash}_${wsHash}`;
export const rpcChannelNameOf = (profileKey: string): string => `rumik-sqlite-rpc:${profileKey}`;
export const authChannelNameOf = (userHash: string): string => `rumik-sqlite-auth:${userHash}`;
export const retiredKeyOf = (userHash: string): string => `rumik.sqlite.retired:${userHash}`;
/** The OPFS directory a pool lives in, as `installOpfsSAHPoolVfs` takes it. */
export const poolDirectoryOf = (userHash: string, wsHash: string): string =>
  `/${OPFS_REPLICAS_ROOT}/${userHash}/${wsHash}`;
