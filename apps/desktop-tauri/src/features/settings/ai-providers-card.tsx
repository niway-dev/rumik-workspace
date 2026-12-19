import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { commands, type ProviderConfig, type ProviderKind, type ProviderView } from "@/bindings";
import { AI_PROVIDERS_CHANGED } from "@/features/notes/ai/note-ai-runner-choice";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { Select } from "@/ui/select";
import { TextField } from "@/ui/text-field";
import styles from "./settings.module.css";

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
 * keeps it in the OS keychain: this card never reads it back, it only learns whether one is
 * stored. The note text goes to the provider's host only when the member runs a request with it.
 */
export function AiProvidersCard({ api = tauriApi }: { api?: AiProvidersSettingsApi }) {
  const t = useTranslations();
  const [providers, setProviders] = useState<ProviderView[]>([]);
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
      // No native core (a browser preview, a test): the card shows an empty list.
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
      setLabel("");
      setModel("");
      setBaseUrl("");
      setNewKey("");
    });

  return (
    <Card title={t("aiProviders.title")} description={t("aiProviders.description")}>
      {providers.length === 0 ? <p className={styles.hint}>{t("aiProviders.empty")}</p> : null}
      {providers.map((provider) => (
        <ProviderRow
          key={provider.id}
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
      <form
        className={styles.row}
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <div>
          <p className={styles.label}>{t("aiProviders.addHeading")}</p>
          <label className={styles.hint} htmlFor="ai-provider-kind">
            {t("aiProviders.kindLabel")}
          </label>
          <Select
            id="ai-provider-kind"
            value={kind}
            onChange={(event) => setKind(event.target.value as ProviderKind)}
          >
            {KINDS.map((value) => (
              <option key={value} value={value}>
                {t(`aiProviders.kind.${value}`)}
              </option>
            ))}
          </Select>
          <TextField
            aria-label={t("aiProviders.nameLabel")}
            placeholder={t("aiProviders.nameLabel")}
            value={label}
            maxLength={60}
            onChange={(event) => setLabel(event.target.value)}
          />
          <TextField
            aria-label={t("aiProviders.modelLabel")}
            placeholder={t("aiProviders.modelLabel")}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
          {kind === "ollama" || kind === "openaiCompatible" ? (
            <TextField
              aria-label={t("aiProviders.baseUrlLabel")}
              placeholder={t("aiProviders.baseUrlLabel")}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          ) : null}
          {kind === "ollama" ? null : (
            <TextField
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={t("aiProviders.newKeyLabel")}
              placeholder={t("aiProviders.newKeyLabel")}
              value={newKey}
              onChange={(event) => setNewKey(event.target.value)}
            />
          )}
          <p className={styles.hint}>{t("aiProviders.keyHint")}</p>
        </div>
        <Button
          variant="primary"
          type="submit"
          disabled={label.trim() === "" || model.trim() === ""}
        >
          {t("aiProviders.add")}
        </Button>
      </form>
      {failure === null ? null : <p role="alert">{failure}</p>}
    </Card>
  );
}

function ProviderRow({
  provider,
  onSetKey,
  onClearKey,
  onRemove,
}: {
  provider: ProviderView;
  onSetKey(key: string): Promise<void>;
  onClearKey(): Promise<void>;
  onRemove(): Promise<void>;
}) {
  const t = useTranslations();
  const [key, setKey] = useState("");
  const needsKey = provider.kind !== "ollama";
  return (
    <div className={styles.row}>
      <div>
        <p className={styles.label}>{provider.label}</p>
        <p className={styles.hint}>
          {t(`aiProviders.kind.${provider.kind}`)} · {provider.model} ·{" "}
          {provider.local
            ? t("aiProviders.hostLocal", { host: provider.host })
            : t("aiProviders.hostRemote", { host: provider.host })}
        </p>
        {needsKey ? (
          <>
            <p className={styles.hint}>
              {provider.hasKey ? t("aiProviders.keyStored") : t("aiProviders.keyMissing")}
            </p>
            <TextField
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={t("aiProviders.keyFor", { name: provider.label })}
              placeholder={t("aiProviders.keyPlaceholder")}
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </>
        ) : null}
      </div>
      <div>
        {needsKey ? (
          <>
            <Button
              variant="primary"
              disabled={key === ""}
              onClick={() => {
                const value = key;
                // The field is emptied at once: the key lives in the Rust core from here on.
                setKey("");
                void onSetKey(value);
              }}
            >
              {t("aiProviders.saveKey")}
            </Button>{" "}
            {provider.hasKey ? (
              <Button variant="ghost" onClick={() => void onClearKey()}>
                {t("aiProviders.clearKey")}
              </Button>
            ) : null}{" "}
          </>
        ) : null}
        <Button variant="ghost" onClick={() => void onRemove()}>
          {t("aiProviders.remove")}
        </Button>
      </div>
    </div>
  );
}
