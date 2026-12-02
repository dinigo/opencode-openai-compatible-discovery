import type { Model, Plugin, Provider } from "@opencode/plugin"
import type { DiscoverySnapshot } from "./discovery.ts"

export type ProviderEditor = Parameters<Parameters<Plugin.Context["provider"]["transform"]>[0]>[0]

export function reconcileModels(
  existingModels: ReadonlyMap<string, Model.Info>,
  discoveredModels: readonly Model.Info[],
  managedIDs: ReadonlySet<string>,
): { models: Model.Info[]; managedIDs: Set<string> } {
  const reconciled = new Map<string, Model.Info>(existingModels)
  for (const id of managedIDs) reconciled.delete(id)

  const nextManaged = new Set<string>()
  for (const model of discoveredModels) {
    const wasManaged = managedIDs.has(model.id)
    if (!reconciled.has(model.id) || wasManaged) {
      reconciled.set(model.id, model)
      nextManaged.add(model.id)
    }
  }
  return { models: [...reconciled.values()], managedIDs: nextManaged }
}

export function publishSnapshot(
  editor: ProviderEditor,
  snapshot: DiscoverySnapshot,
  managedIDs: ReadonlySet<string>,
  providerID: Provider.ID,
  runtime: string,
  settings: Record<string, unknown>,
  providerName?: string,
): Set<string> {
  if (!snapshot.available) return new Set(managedIDs)
  const existing = editor.get(providerID)
  if (existing) {
    const reconciled = reconcileModels(existing.models, snapshot.models, managedIDs)
    editor.update(providerID, (provider) => {
      if (providerName !== undefined) provider.name = providerName
      provider.package = runtime
      provider.activation = "enabled"
      provider.settings = { ...provider.settings, ...settings }
    })
    editor.models.set(providerID, reconciled.models)
    return reconciled.managedIDs
  }
  if (snapshot.models.length === 0) return new Set(managedIDs)
  editor.add({
    info: {
      id: providerID,
      name: providerName ?? (providerID === "local" ? "Local" : providerID),
      activation: "enabled",
      package: runtime,
      settings,
    },
    models: snapshot.models,
  })
  return new Set(snapshot.models.map((model) => model.id))
}
