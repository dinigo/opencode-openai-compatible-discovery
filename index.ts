/** OpenCode V2 discovery for a local OpenAI-compatible model inventory. */
import { Plugin, type Provider } from "@opencode/plugin"
import { type DiscoverySnapshot, discoverModels } from "./discovery.ts"
import { snapshotsDiffer, startRefreshLifecycle } from "./lifecycle.ts"
import { publishSnapshot } from "./registry.ts"

const PROVIDER_ID = "local" as Provider.ID
const RUNTIME = "@opencode/ai/providers/openai-compatible"
const REFRESH_MS = 60_000
const TIMEOUT_MS = 3_000

export default Plugin.define({
  id: "openai-compat-provider",
  async setup(ctx) {
    if (typeof ctx.options?.baseURL !== "string" || !ctx.options.baseURL.trim()) return
    const baseURL = ctx.options.baseURL.trim().replace(/\/+$/, "")
    const apiKey = typeof ctx.options.apiKey === "string" ? ctx.options.apiKey.trim() : ""
    const settings: Record<string, unknown> = { baseURL, ...(apiKey ? { apiKey } : {}) }
    const controller = new AbortController()
    const { signal } = controller
    const load = () => discoverModels({ baseURL, apiKey, signal, timeoutMs: TIMEOUT_MS, providerID: PROVIDER_ID })
    let snapshot: DiscoverySnapshot = await load()
    let managedIDs = new Set<string>()

    await ctx.provider.transform((editor) => {
      managedIDs = publishSnapshot(editor, snapshot, managedIDs, PROVIDER_ID, RUNTIME, settings)
    })

    const publish = async (next: DiscoverySnapshot) => {
      const previousSnapshot = snapshot
      const previousManaged = managedIDs
      snapshot = next
      try {
        await ctx.provider.reload()
      } catch (error) {
        snapshot = previousSnapshot
        managedIDs = previousManaged
        throw error
      }
    }
    const stopRefreshing = startRefreshLifecycle({
      signal,
      intervalMs: REFRESH_MS,
      load,
      shouldPublish: (next) => snapshotsDiffer(snapshot, next),
      publish,
      onError: (error) => console.warn("[openai-compat-provider] Failed to refresh model registry", error),
    })

    return () => {
      controller.abort()
      stopRefreshing()
    }
  },
})
