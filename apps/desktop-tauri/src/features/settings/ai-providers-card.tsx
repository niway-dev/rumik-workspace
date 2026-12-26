import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, ChoiceMenu, Input, SettingsGroup, SettingsRow } from "@rumik/web-ui";
import { commands, type ProviderConfig, type ProviderKind, type ProviderView } from "@/bindings";
import { AI_PROVIDERS_CHANGED } from "@/features/notes/ai/note-ai-runner-choice";

const styles = stylex.create({
  line: { display: "block" },
  actions: { display: "flex", flexWrap: "wrap", gap: "4px", justifyContent: "flex-end" },
  keyField: { width: "220px" },
  form: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "grid",
    gap: "8px",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    padding: "14px 16px",
  },
  formTitle: { fontSize: typeScale.ui, fontWeight: 600, gridColumn: "1 / -1", margin: 0 },
  formHint: {
    color: v5.ink3,
    fontSize: typeScale.label,
    gridColumn: "1 / -1",
    lineHeight: 1.5,
    margin: 0,
  },
  formSubmit: { gridColumn: "1 / -1", justifySelf: "start" },
  alert: { color: v5.danger, fontSize: typeScale.label, margin: 0, padding: "0 16px 12px" },
});

export type AiProvidersSettingsApi = {
  list(): Promise<ProviderView[]>;
  save(config: ProviderConfig): Promise<ProviderView>;
  remove(providerId: string): Promise<void>;
  setKey(providerId: string, key: string): Promise<ProviderView>;
  clearKey(providerId: string): Promise<ProviderView>;
};

const tauriApi: AiProvidersSettingsApi = {
  list: () => commands.aiProvidersList(),
  save: (config) => commands.aiProviderSave(config),
  remove: async (providerId) => {
    await commands.aiProviderRemove(providerId);
  },
  setKey: (providerId, key) => commands.aiKeySet(providerId, key),
  clearKey: (providerId) => commands.aiKeyClear(providerId),
};

const KINDS: ProviderKind[] = ["anthropic", "openai", "gemini", "ollama", "openaiCompatible"];

const newProviderId = (kind: ProviderKind): string =>
  `${kind === "openaiCompatible" ? "compat" : kind}-${crypto.randomUUID().slice(0, 8)}`;

const reasonOf = (error: unknown, fallback: string): string =>
  typeof error === "string" && error !== ""
    ? error
    : error instanceof Error && error.message !== ""
      ? error.message
      : fallback;

/**
 * The bring-your-own-key AI providers. A key is typed here once and goes to the Rust core, which
 * keeps it in the OS keychain: this group never reads it back, it only learns whether one is
 * stored. The note text goes to the provider's host only when the member runs a request with it.
 */
export function AiProvidersCard({ api = tauriApi }: { api?: AiProvidersSettingsApi }) {
  const t = useTranslations();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [kind, setKind] = useState<ProviderKind>("anthropic");
  const [label, setLabel] = useState("");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [newKey, setNewKey] = useState("");

  useEffect(() => {
    let live = true;
    api
      .list()
      .then((next) => {
        if (live) setProviders(next);
      })
      // No native core (a browser preview, a test): the list stays empty.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api]);

  const changed = useCallback(() => window.dispatchEvent(new Event(AI_PROVIDERS_CHANGED)), []);
  const upsert = (view: ProviderView) =>
    setProviders((current) =>
      current.some((p) => p.id === view.id)
        ? current.map((p) => (p.id === view.id ? view : p))
        : [...current, view],
    );

  const attempt = async (action: () => Promise<void>) => {
    setFailure(null);
    try {
      await action();
      changed();
    } catch (error) {
      setFailure(reasonOf(error, t("aiProviders.saveFailed")));
    }
  };

  const closeForm = () => {
    setLabel("");
    setModel("");
    setBaseUrl("");
    setNewKey("");
    setAdding(false);
  };

  const add = () =>
    attempt(async () => {
      const saved = await api.save({
        id: newProviderId(kind),
        kind,
        label: label.trim(),
        baseUrl: baseUrl.trim(),
        model: model.trim(),
      });
      upsert(saved);
      if (newKey !== "") upsert(await api.setKey(saved.id, newKey));
      closeForm();
    });

  return (
    <SettingsGroup
      title={t("settingsDesktop.groups.providers")}
      scope="device"
      action={
        <Button
          variant="outline"
          size="sm"
          onClick={() => (adding ? closeForm() : setAdding(true))}
        >
          {adding ? t("settingsDesktop.cancelAdd") : t("settingsDesktop.addProvider")}
        </Button>
      }
    >
      {providers.length === 0 ? (
        <SettingsRow
          settingId="ai-providers"
          label={t("aiProviders.empty")}
          hint={t("settingsRegistry.settings.ai-providers.hint")}
        />
      ) : null}
      {providers.map((provider, index) => (
        <ProviderRow
          key={provider.id}
          settingId={index === 0 ? "ai-providers" : undefined}
          provider={provider}
          onSetKey={(key) => attempt(async () => upsert(await api.setKey(provider.id, key)))}
          onClearKey={() => attempt(async () => upsert(await api.clearKey(provider.id)))}
          onRemove={() =>
            attempt(async () => {
              await api.remove(provider.id);
              setProviders((current) => current.filter((p) => p.id !== provider.id));
            })
          }
        />
      ))}
      {adding ? (
        <form
          {...stylex.props(styles.form)}
          aria-label={t("aiProviders.addHeading")}
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <p {...stylex.props(styles.formTitle)}>{t("aiProviders.addHeading")}</p>
          <ChoiceMenu
            field
            label={t("aiProviders.kindLabel")}
            value={kind}
            options={KINDS.map((value) => ({ value, label: t(`aiProviders.kind.${value}`) }))}
            onChange={(value) => setKind(value as ProviderKind)}
          />
          <Input
            aria-label={t("aiProviders.nameLabel")}
            placeholder={t("aiProviders.nameLabel")}
            value={label}
            maxLength={60}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Input
            aria-label={t("aiProviders.modelLabel")}
            placeholder={t("aiProviders.modelLabel")}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
          {kind === "ollama" || kind === "openaiCompatible" ? (
            <Input
              aria-label={t("aiProviders.baseUrlLabel")}
              placeholder={t("aiProviders.baseUrlLabel")}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          ) : null}
          {kind === "ollama" ? null : (
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={t("aiProviders.newKeyLabel")}
              placeholder={t("aiProviders.newKeyLabel")}
              value={newKey}
              onChange={(event) => setNewKey(event.target.value)}
            />
          )}
          <p {...stylex.props(styles.formHint)}>{t("aiProviders.keyHint")}</p>
          <Button
            type="submit"
            size="sm"
            style={styles.formSubmit}
            disabled={label.trim() === "" || model.trim() === ""}
          >
            {t("aiProviders.add")}
          </Button>
        </form>
      ) : null}
      {failure === null ? null : (
        <p role="alert" {...stylex.props(styles.alert)}>
          {failure}
        </p>
      )}
    </SettingsGroup>
  );
}

function ProviderRow({
  settingId,
  provider,
  onSetKey,
  onClearKey,
  onRemove,
}: {
  settingId?: string;
  provider: ProviderView;
  onSetKey(key: string): Promise<void>;
  onClearKey(): Promise<void>;
  onRemove(): Promise<void>;
}) {
  const t = useTranslations();
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const needsKey = provider.kind !== "ollama";
  const save = () => {
    if (key === "") return;
    const value = key;
    // The field is emptied at once: the key lives in the Rust core from here on.
    setKey("");
    setReplacing(false);
    void onSetKey(value);
  };
  return (
    <SettingsRow
      settingId={settingId}
      label={provider.label}
      hint={
        <>
          <span {...stylex.props(styles.line)}>
            {t(`aiProviders.kind.${provider.kind}`)} · {provider.model}
          </span>
          {needsKey ? (
            <span {...stylex.props(styles.line)}>
              {provider.hasKey ? t("aiProviders.keyStored") : t("aiProviders.keyMissing")}
            </span>
          ) : null}
          <span {...stylex.props(styles.line)}>
            {provider.local
              ? t("aiProviders.hostLocal", { host: provider.host })
              : t("aiProviders.hostRemote", { host: provider.host })}
          </span>
        </>
      }
    >
      <span {...stylex.props(styles.actions)}>
        {needsKey && (!provider.hasKey || replacing) ? (
          <>
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              style={styles.keyField}
              aria-label={t("aiProviders.keyFor", { name: provider.label })}
              placeholder={t("aiProviders.keyPlaceholder")}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") save();
                if (event.key === "Escape") {
                  setKey("");
                  setReplacing(false);
                }
              }}
            />
            <Button size="sm" disabled={key === ""} onClick={save}>
              {t("aiProviders.saveKey")}
            </Button>
          </>
        ) : null}
        {needsKey && provider.hasKey ? (
          <>
            {replacing ? null : (
              <Button variant="outline" size="sm" onClick={() => setReplacing(true)}>
                {t("settingsDesktop.replaceKey")}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => void onClearKey()}>
              {t("aiProviders.clearKey")}
            </Button>
          </>
        ) : null}
        <Button variant="ghost" size="sm" onClick={() => void onRemove()}>
          {t("aiProviders.remove")}
        </Button>
      </span>
    </SettingsRow>
  );
}
