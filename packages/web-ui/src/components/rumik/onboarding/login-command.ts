import { RUMIK_CLOUD_SITE_URL } from "@rumik/domain/deployment";

export function loginCommand(siteUrl: string, key: string): string {
  const cloud = siteUrl === RUMIK_CLOUD_SITE_URL || siteUrl === RUMIK_CLOUD_SITE_URL + "/";
  return cloud ? `rumik auth login --key ${key}` : `rumik auth login --url ${siteUrl} --key ${key}`;
}
