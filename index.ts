/** OpenCode V2 discovery for a local OpenAI-compatible model inventory. */
import { Plugin, Provider } from "@opencode/plugin"
import { isRecord } from "./adapters.ts"
import { type DiscoverySnapshot, discoverModels } from "./discovery.ts"
import { snapshotsDiffer, startRefreshLifecycle } from "./lifecycle.ts"
import { publishSnapshot } from "./registry.ts"

const DEFAULT_PROVIDER_ID = "local"
const RUNTIME = "@opencode/ai/providers/openai-compatible"
const DEFAULT_REFRESH_MS = 60_000
const DEFAULT_TIMEOUT_MS = 3_000
const MAX_TIMER_MS = 2_147_483_647

function readDuration(value: unknown, fallback: number, option: string, providerID: string): number {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    throw new Error(`${option} for provider ${providerID} must be an integer from 1 to ${MAX_TIMER_MS} milliseconds`)
  }
  return value
}

function readProvider(options: Record<string, unknown>, baseURL: string) {
  const { providerID = DEFAULT_PROVIDER_ID, providerName, apiKey, includeModels } = options
  if (typeof providerID !== "string" || !/^[\w.-]+$/.test(providerID.trim())) {
    throw new Error("providerID must contain only letters, digits, underscores, hyphens, or dots")
  }
  if (providerName !== undefined && (typeof providerName !== "string" || !providerName.trim())) {
    throw new Error("providerName must be a non-empty string")
  }
  const id = Provider.ID.make(providerID.trim())
  if (
    includeModels !== undefined &&
    (!Array.isArray(includeModels) || includeModels.some((modelID) => typeof modelID !== "string" || !modelID.trim()))
  ) {
    throw new Error(`includeModels for provider ${id} must be an array of non-empty model IDs`)
  }
  return {
    providerID: id,
    providerName: providerName?.trim(),
    baseURL: baseURL.trim().replace(/\/+$/, ""),
    apiKey: typeof apiKey === "string" ? apiKey.trim() : "",
    refreshMs: readDuration(options.refreshMs, DEFAULT_REFRESH_MS, "refreshMs", id),
    timeoutMs: readDuration(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs", id),
    includeModels: includeModels === undefined ? undefined : new Set<string>(includeModels),
  }
}

export default Plugin.define({
  id: "openai-compat-provider",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const providers =
      typeof options.baseURL === "string" && options.baseURL.trim() ? [readProvider(options, options.baseURL)] : []
    if (options.providers !== undefined) {
      if (!Array.isArray(options.providers)) throw new Error("providers must be an array")
      for (const [index, provider] of options.providers.entries()) {
        if (!isRecord(provider) || typeof provider.baseURL !== "string" || !provider.baseURL.trim()) {
          throw new Error(`providers[${index}].baseURL must be a non-empty string`)
        }
        providers.push(readProvider(provider, provider.baseURL))
      }
    }
    if (!providers.length) return
    if (new Set(providers.map(({ providerID }) => providerID)).size !== providers.length) {
      throw new Error("Each configured provider must have a unique providerID")
    }

    const controller = new AbortController()
    const { signal } = controller
    const sources = await Promise.all(
      providers.map(async ({ providerID, providerName, baseURL, apiKey, refreshMs, timeoutMs, includeModels }) => {
        const load = () => discoverModels({ baseURL, apiKey, signal, timeoutMs, providerID, includeModels })
        return {
          providerID,
          providerName,
          refreshMs,
          settings: { baseURL, ...(apiKey ? { apiKey } : {}) },
          load,
          snapshot: await load(),
          managedIDs: new Set<string>(),
        }
      }),
    )

    await ctx.provider.transform((editor) => {
      for (const source of sources) {
        const { snapshot, managedIDs, providerID, providerName, settings } = source
        source.managedIDs = publishSnapshot(editor, snapshot, managedIDs, providerID, RUNTIME, settings, providerName)
      }
    })

    const stopRefreshing = sources.map((source) =>
      startRefreshLifecycle({
        signal,
        intervalMs: source.refreshMs,
        load: source.load,
        shouldPublish: (next) => snapshotsDiffer(source.snapshot, next),
        async publish(next: DiscoverySnapshot) {
          const { snapshot, managedIDs } = source
          source.snapshot = next
          try {
            await ctx.provider.reload()
          } catch (error) {
            source.snapshot = snapshot
            source.managedIDs = managedIDs
            throw error
          }
        },
        onError: (error) => console.warn(`[openai-compat-provider] Failed to refresh ${source.providerID}`, error),
      }),
    )

    return () => {
      controller.abort()
      for (const stop of stopRefreshing) stop()
    }
  },
})
