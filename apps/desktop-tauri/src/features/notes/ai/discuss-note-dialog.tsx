import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "@rumik/i18n";
import { AGENT_APPS, buildNoteContext, noteAudioSection, type AgentApp } from "@rumik/domain/docs";
import { AgentHandoffDialog } from "@rumik/web-ui";
import { commands, type NoteAudioDto } from "@/bindings";

/**
 * "Discuss with AI": the whole note as a text the member edits, then copies into any AI or opens
 * in an app with the text written in its composer. Rumik sends nothing and starts no agent. Opening
 * an app also copies the text, because an app that is missing opens nothing and reports no error,
 * and one the text is too long for opens empty.
 */
export function DiscussNoteDialog({
  title,
  markdown,
  audioParts,
  audioPaths,
  onClose,
  openApp = commands.openAgentApp,
}: {
  title: string;
  markdown: string;
  audioParts: readonly NoteAudioDto[];
  audioPaths(audioIds: readonly string[]): Promise<string[]>;
  onClose(): void;
  openApp?(app: AgentApp, prompt: string | null): Promise<unknown>;
}) {
  const t = useTranslations("noteDiscuss");
  const locale = useLocale();
  const [text, setText] = useState(() => buildNoteContext({ title, markdown }));
  const [paths, setPaths] = useState<readonly string[]>([]);
  const [withAudio, setWithAudio] = useState(false);
  const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    void audioPaths(audioParts.map((part) => part.audioId)).then(
      (found) => {
        // Once the text names the files, the list stays as the member saw it.
        if (live) setPaths((current) => (current.length > 0 ? current : found));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [audioParts, audioPaths]);

  // Added and removed as one piece, so the member's own edits stay.
  const audioText = `\n\n${noteAudioSection(paths)}`;
  const tooLong = useMemo(
    () => AGENT_APPS.filter((app) => text.length > app.promptLimit).map((app) => app.name),
    [text],
  );

  const open = async (id: string) => {
    const app = AGENT_APPS.find((entry) => entry.id === id);
    if (app === undefined) return;
    const fits = text.length <= app.promptLimit;
    setStatus(null);
    const copied = await navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
    try {
      // An empty app with nothing to paste into it helps nobody.
      if (!fits && !copied) throw new Error("The text could not be copied.");
      await openApp(app.id, fits ? text : null);
      const outcome = !fits ? "openedEmpty" : copied ? "opened" : "openedOnly";
      setStatus({ text: t(outcome, { app: app.name }), failed: false });
    } catch {
      setStatus({ text: t("openFailed", { app: app.name }), failed: true });
    }
  };

  return (
    <AgentHandoffDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      labels={{
        title: t("title"),
        description: t("description"),
        textLabel: t("textLabel"),
        copy: t("copy"),
        copied: t("copied"),
        close: t("close"),
        audioOption: t("audio"),
      }}
      text={text}
      onTextChange={(next) => {
        setText(next);
        setStatus(null);
      }}
      onCopy={(shown) => navigator.clipboard.writeText(shown)}
      {...(paths.length === 0
        ? {}
        : {
            audioOption: {
              path: paths.join(", "),
              checked: withAudio,
              onCheckedChange: (checked: boolean) => {
                setWithAudio(checked);
                setStatus(null);
                setText((shown) =>
                  checked ? shown + audioText : shown.replace(audioText, () => ""),
                );
              },
            },
          })}
      openIn={{
        label: t("openIn"),
        apps: AGENT_APPS,
        onOpen: (id) => void open(id),
        hint:
          tooLong.length === 0
            ? null
            : t("tooLong", { apps: new Intl.ListFormat(locale).format(tooLong) }),
        status,
      }}
    />
  );
}
