/** OpenCode V2 discovery for a local OpenAI-compatible model inventory. */
import { Plugin, Provider } from "@opencode/plugin"
import { isRecord } from "./adapters.ts"
import { type DiscoverySnapshot, discoverModels } from "./discovery.ts"
import { snapshotsDiffer, startRefreshLifecycle } from "./lifecycle.ts"
import { publishSnapshot } from "./registry.ts"

const DEFAULT_PROVIDER_ID = "local"
const RUNTIME = "@opencode/ai/providers/openai-compatible"
const REFRESH_MS = 60_000
const TIMEOUT_MS = 3_000

function readProvider(options: Record<string, unknown>, baseURL: string) {
  const { providerID = DEFAULT_PROVIDER_ID, providerName, apiKey } = options
  if (typeof providerID !== "string" || !/^[\w.-]+$/.test(providerID.trim())) {
    throw new Error("providerID must contain only letters, digits, underscores, hyphens, or dots")
  }
  if (providerName !== undefined && (typeof providerName !== "string" || !providerName.trim())) {
    throw new Error("providerName must be a non-empty string")
  }
  return {
    providerID: Provider.ID.make(providerID.trim()),
    providerName: providerName?.trim(),
    baseURL: baseURL.trim().replace(/\/+$/, ""),
    apiKey: typeof apiKey === "string" ? apiKey.trim() : "",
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
      providers.map(async ({ providerID, providerName, baseURL, apiKey }) => {
        const load = () => discoverModels({ baseURL, apiKey, signal, timeoutMs: TIMEOUT_MS, providerID })
        return {
          providerID,
          providerName,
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
        intervalMs: REFRESH_MS,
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
