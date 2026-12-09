import { z } from "zod";

export type Actor =
  | { kind: "member"; id: string }
  | { kind: "agent"; id: string }
  | { kind: "integration"; id: "github" }
  | { kind: "system"; id: "system" };

export const actorSchema: z.ZodType<Actor> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("member"), id: z.string().min(1) }),
  z.object({ kind: z.literal("agent"), id: z.string().min(1) }),
  z.object({ kind: z.literal("integration"), id: z.literal("github") }),
  z.object({ kind: z.literal("system"), id: z.literal("system") }),
]);
