/*
 * Feature flags for dev builds, consumed as `@rumik/domain/flags`.
 *
 * To declare one: add an entry here, read it in the feature with `useFeatureFlag("id")`, and delete
 * the entry and the call when the feature ships. Never invent a flag without a feature behind it.
 */

export type FeatureFlagDefinition = { id: string; label: string; description: string };

const DECLARED = [] as const satisfies readonly FeatureFlagDefinition[];

/** The ids product code may pass to `useFeatureFlag`. Never while the list is empty. */
export type FeatureFlagId = (typeof DECLARED)[number]["id"];

/** Every flag, in the order the Developer settings page lists them. */
export const FEATURE_FLAGS: readonly FeatureFlagDefinition[] = DECLARED;
