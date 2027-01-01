import { api } from "@rumik/convex-api/convex/_generated/api";
import { useTranslations } from "@rumik/i18n";
import { useMyUsername } from "@rumik/sync-react";
import { UsernameSetting } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useSettingsWrites } from "./team-frame";

export function DesktopUsername({ workspaceId }: { workspaceId: string }) {
  const client = useConvexClient();
  const mine = useMyUsername();
  const { copy, save } = useSettingsWrites();
  const t = useTranslations("github.account");
  return (
    <UsernameSetting
      {...mine}
      onSave={(username) =>
        save(() => client.mutation(api.members.setMyUsername, { workspaceId, username }))
      }
      copy={{ loading: t("loading"), save: copy.general.save, saving: copy.general.saving }}
    />
  );
}
