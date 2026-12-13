// References to a view: a stored view row, a built-in preset, or (in pins only) a whole team.
import { z } from "zod";

export const TEAM_PRESET_IDS = ["all-issues", "active", "needs-attention", "agent-leases"] as const;
export const PERSONAL_PRESET_IDS = ["my-active-work", "today", "this-week"] as const;
export const PRESET_IDS = [...TEAM_PRESET_IDS, ...PERSONAL_PRESET_IDS] as const;

export type TeamPresetId = (typeof TEAM_PRESET_IDS)[number];
export type PersonalPresetId = (typeof PERSONAL_PRESET_IDS)[number];
export type PresetId = (typeof PRESET_IDS)[number];

const isTeamPresetId = (id: PresetId): id is TeamPresetId =>
  (TEAM_PRESET_IDS as readonly string[]).includes(id);

const viewKindSchema = z.strictObject({ kind: z.literal("view"), id: z.string().min(1) });

// Team presets carry the team they apply to; personal presets carry none.
const presetKindSchema = z
  .strictObject({
    kind: z.literal("preset"),
    id: z.enum(PRESET_IDS),
    teamId: z.string().min(1).optional(),
  })
  .refine((ref) => (isTeamPresetId(ref.id) ? ref.teamId !== undefined : ref.teamId === undefined), {
    message: "team presets require a teamId and personal presets must not have one",
    path: ["teamId"],
  });

const teamKindSchema = z.strictObject({ kind: z.literal("team"), teamId: z.string().min(1) });

/** A ref that can appear in `pins`: a view, a preset, or a whole team. */
export const pinRefSchema = z.union([viewKindSchema, presetKindSchema, teamKindSchema]);
/** The same three kinds; `team` is only valid in `pins`, so a default view uses `defaultViewRefSchema`. */
export const viewRefSchema = pinRefSchema;
/** A ref a default view can hold: a view or a preset, never a team. */
export const defaultViewRefSchema = z.union([viewKindSchema, presetKindSchema]);

export type PinRef = z.infer<typeof pinRefSchema>;
export type ViewRef = PinRef;
export type DefaultViewRef = z.infer<typeof defaultViewRefSchema>;

export type ReadableScopes = {
  /** Ids of view rows that are present and not archived. */
  viewIds: ReadonlySet<string>;
  /** Teams whose scope is warm. A team row in the `ws` scope is NOT proof of readability. */
  warmTeamIds: ReadonlySet<string>;
  /** An admin on the web reads any team without a warm scope. */
  isAdminOnWeb: boolean;
};

/** Whether the viewer can open what `ref` points at right now. */
export function isRefReadable(ref: PinRef | DefaultViewRef, readable: ReadableScopes): boolean {
  switch (ref.kind) {
    case "view":
      return readable.viewIds.has(ref.id);
    case "team":
      return readable.isAdminOnWeb || readable.warmTeamIds.has(ref.teamId);
    case "preset":
      if (ref.teamId === undefined) return true;
      return readable.isAdminOnWeb || readable.warmTeamIds.has(ref.teamId);
  }
}

/** The readable refs, in their original order. The input is not mutated. */
export function visibleRefs<T extends PinRef | DefaultViewRef>(
  refs: readonly T[],
  readable: ReadableScopes,
): T[] {
  return refs.filter((ref) => isRefReadable(ref, readable));
}
