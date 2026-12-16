import { guardedQuery } from "./lib/guard";
import * as model from "./model/github";

/** Where GitHub stands for this workspace: the App's source, the manifest gate and the installation. Never a secret. */
export const getSetupStatus = guardedQuery({
  args: {},
  handler: (ctx, args) => model.getSetupStatus(ctx, ctx.access, args),
});
