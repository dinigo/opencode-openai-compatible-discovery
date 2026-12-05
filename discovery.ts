import type { Model, Provider } from "@opencode/plugin"
import {
  extractInlineMetadata,
  isRecord,
  type JSONResult,
  mergeMetadata,
  type NormalizedModelMetadata,
  type RawModelEntry,
  SPECIALIZED_ADAPTERS,
} from "./adapters.ts"

export type DiscoverySnapshot = { available: true; models: Model.Info[] } | { available: false; reason: string }

interface DiscoverModelsOptions {
  baseURL: string
  apiKey: string
  signal: AbortSignal
  timeoutMs: number
  providerID: Provider.ID
  includeModels?: ReadonlySet<string>
  thinking?: ReadonlyMap<string, readonly string[]>
}

const ZERO_COST = 0 as Model.Info["cost"][number]["input"]

function projectModel(
  id: string,
  metadata: NormalizedModelMetadata,
  providerID: Provider.ID,
  configuredEfforts: readonly string[] | undefined,
): Model.Info {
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
    variants: configuredEfforts
      ? configuredEfforts.map((effort) => ({
          id: effort as Model.VariantID,
          settings: {},
          body: { chat_template_kwargs: effort === "off" ? { enable_thinking: false } : { reasoning_effort: effort } },
        }))
      : [...new Set(efforts)]
          .filter((effort) => effort.trim().length > 0)
          .map((effort) => ({ id: effort as Model.VariantID, settings: { reasoningEffort: effort } })),
  }
}

function normalizeInventory(
  entries: readonly RawModelEntry[],
  enrichment: ReadonlyMap<string, NormalizedModelMetadata> | undefined,
  providerID: Provider.ID,
  thinkingByModel?: ReadonlyMap<string, readonly string[]>,
): Model.Info[] {
  const models = new Map<string, Model.Info>()
  for (const entry of entries) {
    if (typeof entry?.id !== "string" || !entry.id.trim()) continue
    const metadata = mergeMetadata(extractInlineMetadata(entry), enrichment?.get(entry.id))
    if (metadata.isChat === false) continue
    models.set(entry.id, projectModel(entry.id, metadata, providerID, thinkingByModel?.get(entry.id)))
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}

async function loadJSON(url: string, apiKey: string, signal: AbortSignal, timeoutMs: number): Promise<JSONResult> {
  try {
    const response = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    })
    if (!response.ok) return { available: false, reason: `http-${response.status}` }
    return { available: true, data: await response.json(), headers: response.headers ?? new Headers() }
  } catch (error) {
    const name = isRecord(error) ? error.name : undefined
    return {
      available: false,
      reason:
        error instanceof SyntaxError
          ? "invalid-json"
          : name === "AbortError" || name === "TimeoutError"
            ? "aborted"
            : "transport",
    }
  }
}

export async function discoverModels({
  baseURL,
  apiKey,
  signal,
  timeoutMs,
  providerID,
  includeModels,
  thinking,
}: DiscoverModelsOptions): Promise<DiscoverySnapshot> {
  const fetchJSON = (url: string) => loadJSON(url, apiKey, signal, timeoutMs)
  const inventory = await fetchJSON(`${baseURL}/models`)
  if (!inventory.available) {
    return { available: false, reason: inventory.reason }
  }
  const rawEntries = isRecord(inventory.data) ? inventory.data.data : undefined
  if (!Array.isArray(rawEntries) || signal.aborted) {
    return { available: false, reason: "invalid-inventory" }
  }

  const entries = rawEntries as RawModelEntry[]
  // Detection and enrichment depend on the complete catalogue, before any model selection.
  const adapter = SPECIALIZED_ADAPTERS.find((candidate) => candidate.matches(entries, inventory.headers))
  const enrichment = await adapter?.enrich(entries, { baseURL, loadJSON: fetchJSON })
  if (signal.aborted) {
    return { available: false, reason: "aborted" }
  }

  const models = normalizeInventory(entries, enrichment, providerID, thinking)
  return { available: true, models: includeModels ? models.filter(({ id }) => includeModels.has(id)) : models }
}
