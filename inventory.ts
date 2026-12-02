import type { Model, Provider } from "@opencode/plugin"
import {
  genericAdapter,
  type ModelMetadataAdapter,
  mergeMetadata,
  type NormalizedModelMetadata,
  type RawModelEntry,
} from "./adapters.ts"

const ZERO_COST = 0 as Model.Info["cost"][number]["input"]

function projectModel(id: string, metadata: NormalizedModelMetadata, providerID: Provider.ID): Model.Info {
  const modelID = id as Model.ID
  const supportsImages = metadata.supportsImages === true
  const supportsTools = metadata.supportsTools ?? true
  const efforts = metadata.reasoningEfforts ?? []
  return {
    id: modelID,
    modelID,
    providerID,
    name: id,
    type: "chat",
    status: "active",
    enabled: true,
    headers: {},
    settings: {},
    cost: [{ input: ZERO_COST, output: ZERO_COST, cache: { read: ZERO_COST, write: ZERO_COST } }],
    limit: { context: metadata.contextLimit ?? 0, output: metadata.outputLimit ?? 0 },
    capabilities: { tools: supportsTools, input: supportsImages ? ["text", "image"] : ["text"], output: ["text"] },
    time: { released: 0 },
    variants: [...new Set(efforts)]
      .filter((effort) => effort.trim().length > 0)
      .map((effort) => ({ id: effort as Model.VariantID, settings: { reasoningEffort: effort } })),
  }
}

export function normalizeInventory(
  entries: readonly RawModelEntry[],
  enrichment: ReadonlyMap<string, NormalizedModelMetadata>,
  providerID: Provider.ID,
  adapter?: ModelMetadataAdapter,
): Model.Info[] {
  const models = new Map<string, Model.Info>()
  for (const entry of entries) {
    if (typeof entry?.id !== "string" || !entry.id.trim()) continue
    const base = genericAdapter.extract ? genericAdapter.extract(entry) : {}
    const specialized = adapter?.extract ? adapter.extract(entry) : undefined
    const inline = specialized ? mergeMetadata(specialized, base) : base
    const metadata = mergeMetadata(inline, enrichment.get(entry.id))
    if (metadata.isChat === false) continue
    models.set(entry.id, projectModel(entry.id, metadata, providerID))
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}
