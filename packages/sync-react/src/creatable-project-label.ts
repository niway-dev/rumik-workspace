import { useMemo, useRef } from "react";
import { newLogicalId } from "@rumik/domain/scope";

/** The v5 label palette; automatic label colours rotate through it in order. */
export const LABEL_PALETTE = [
  "#9A8BC4",
  "#6E93C4",
  "#6FA888",
  "#C9A45C",
  "#C98268",
  "#5EA8B0",
] as const;

/** The colour of the nth label created in a scope: the palette rotates, so 6 wraps to the first. */
export function labelColorAt(index: number): string {
  const size = LABEL_PALETTE.length;
  return LABEL_PALETTE[((index % size) + size) % size] as string;
}

export type CreatableKind = "project" | "label";

/** What one create sends: a fresh operation id, the scope, the name, and a colour for labels. */
export type CreateInput = { operationId: string; scopeKey: string; name: string; color?: string };

/**
 * The app's backend call for one create, resolving to the new row's id. Each app passes its own
 * adapter (web calls Convex mutations; desktop calls them through its sync client).
 */
export type CreateAdapter = (kind: CreatableKind, input: CreateInput) => Promise<string>;

/** A row the handlers created: its id, its name, and the colour a label got. */
export type CreatedRow = { kind: CreatableKind; id: string; name: string; color?: string };

export type CreatableProjectAndLabel = {
  onCreateProject(name: string): Promise<string>;
  onCreateLabel(name: string): Promise<string>;
};

/**
 * The create handlers the chip pickers take as `onCreate`. Every call gets a fresh operation id,
 * and a label takes the next colour of the palette, counting from `labelCount` (the labels that
 * exist in the scope) so consecutive creates differ.
 */
export function useCreatableProjectAndLabel(options: {
  scopeKey: string;
  labelCount: number;
  create: CreateAdapter;
  /** Told each row once its create resolved, so a caller can list it before the replica has it. */
  onCreated?: (row: CreatedRow) => void;
}): CreatableProjectAndLabel {
  const { scopeKey, labelCount, create, onCreated } = options;
  // Counts the labels created here, so two creates in a row do not both get the same colour.
  const nextColorIndex = useRef<number | null>(null);
  // Read at call time, so an inline callback does not rebuild the handlers on every render.
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;

  return useMemo(
    () => ({
      onCreateProject: async (name) => {
        const id = await create("project", { operationId: newLogicalId(), scopeKey, name });
        onCreatedRef.current?.({ kind: "project", id, name });
        return id;
      },
      onCreateLabel: async (name) => {
        const index = nextColorIndex.current ?? labelCount;
        nextColorIndex.current = index + 1;
        const color = labelColorAt(index);
        const id = await create("label", {
          operationId: newLogicalId(),
          scopeKey,
          name,
          color,
        });
        onCreatedRef.current?.({ kind: "label", id, name, color });
        return id;
      },
    }),
    [create, scopeKey, labelCount],
  );
}
