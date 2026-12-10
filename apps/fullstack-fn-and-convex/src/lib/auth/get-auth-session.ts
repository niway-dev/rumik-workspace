import { createServerFn } from "@tanstack/react-start";
import { getToken } from "./auth-server";

export const getAuthSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ token: string | null }> => ({
    token: (await getToken()) ?? null,
  }),
);
