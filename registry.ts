import type { Plugin } from "@opencode/plugin"
import type { ProviderConfig } from "./configuration.ts"
import type { DiscoverySnapshot } from "./discovery.ts"

export type ProviderEditor = Parameters<Parameters<Plugin.Context["provider"]["transform"]>[0]>[0]

const RUNTIME = "@opencode/ai/providers/openai-compatible"

export function publishSnapshot(
  editor: ProviderEditor,
  { providerID, providerName, baseURL, apiKey }: ProviderConfig,
  snapshot: DiscoverySnapshot,
): void {
  if (!snapshot.available) return
  const settings = { baseURL, ...(apiKey ? { apiKey } : {}) }
  const existing = editor.get(providerID)
  if (existing) {
    editor.update(providerID, (provider) => {
      if (providerName !== undefined) provider.name = providerName
      provider.package = RUNTIME
      provider.activation = "enabled"
      provider.settings = { ...provider.settings, ...settings }
    })
    // OpenCode replays transforms on a fresh registry. Entries already present belong to other sources.
    editor.models.set(providerID, [
      ...existing.models.values(),
      ...snapshot.models.filter(({ id }) => !existing.models.has(id)),
    ])
    return
  }
  if (snapshot.models.length === 0) return
  editor.add({
    info: {
      id: providerID,
      name: providerName ?? (providerID === "local" ? "Local" : providerID),
      activation: "enabled",
      package: RUNTIME,
      settings,
    },
    models: snapshot.models,
  })
}
