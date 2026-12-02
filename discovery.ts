import type { Model, Provider } from "@opencode/plugin"
import {
  isRecord,
  type JSONResult,
  type NormalizedModelMetadata,
  type RawModelEntry,
  SPECIALIZED_ADAPTERS,
} from "./adapters.ts"
import { normalizeInventory } from "./inventory.ts"

export type DiscoverySnapshot = { available: true; models: Model.Info[] } | { available: false; reason: string }

export interface DiscoverModelsOptions {
  baseURL: string
  apiKey: string
  signal: AbortSignal
  timeoutMs: number
  providerID: Provider.ID
  includeModels?: ReadonlySet<string>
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
  const adapter = SPECIALIZED_ADAPTERS.find((candidate) => candidate.matches(entries, inventory.headers))
  const enrichment: ReadonlyMap<string, NormalizedModelMetadata> = adapter?.enrich
    ? await adapter.enrich(entries, { baseURL, headers: inventory.headers, loadJSON: fetchJSON })
    : new Map()
  if (signal.aborted) {
    return { available: false, reason: "aborted" }
  }

  const models = normalizeInventory(entries, enrichment, providerID, adapter)
  return { available: true, models: includeModels ? models.filter(({ id }) => includeModels.has(id)) : models }
}
