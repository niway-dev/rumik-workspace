/*
 * Feature flags for dev builds, consumed as `@rumik/domain/flags`.
 *
 * To declare one: add an entry here, read it in the feature with `useFeatureFlag("id")`, and delete
 * the entry and the call when the feature ships. Never invent a flag without a feature behind it.
 */

export type FeatureFlagDefinition = { id: string; label: string; description: string };

const DECLARED = [] as const satisfies readonly FeatureFlagDefinition[];

export type FeatureFlagId = (typeof DECLARED)[number]["id"];

export const FEATURE_FLAGS: readonly FeatureFlagDefinition[] = DECLARED;
