import type { Plugin } from "@opencode/plugin"
import type { ProviderConfig } from "./configuration.ts"
import { type DiscoverySnapshot, discoverModels } from "./discovery.ts"
import { publishSnapshot } from "./registry.ts"

interface ProviderSource {
  config: ProviderConfig
  snapshot: DiscoverySnapshot
  timer?: ReturnType<typeof setTimeout>
}

export async function startPublication(
  providers: readonly ProviderConfig[],
  registry: Pick<Plugin.Context["provider"], "transform" | "reload">,
): Promise<() => void> {
  const controller = new AbortController()
  const { signal } = controller
  const sources: ProviderSource[] = await Promise.all(
    providers.map(async (config) => ({ config, snapshot: await discoverModels({ ...config, signal }) })),
  )

  let replayed = false
  let restorationPending = false
  await registry.transform((editor) => {
    replayed = true
    for (const { config, snapshot } of sources) publishSnapshot(editor, config, snapshot)
  })

  async function publish(source: ProviderSource, next: DiscoverySnapshot) {
    if (signal.aborted) return
    const previous = source.snapshot
    const changed =
      next.available && (!previous.available || JSON.stringify(previous.models) !== JSON.stringify(next.models))
    if (!changed && !restorationPending) return

    if (changed) source.snapshot = next
    replayed = false
    try {
      await registry.reload()
      restorationPending = false
    } catch (error) {
      source.snapshot = previous
      // Rebuild if a host read observed the staged snapshot before reload failed.
      if (replayed && !signal.aborted) {
        restorationPending = true
        try {
          await registry.reload()
          restorationPending = false
        } catch (restoreError) {
          throw new AggregateError([error, restoreError], "Failed to publish and restore the model registry")
        }
      }
      throw error
    }
  }

  // Requests run independently; only changes to the shared registry are serialized.
  let publication = Promise.resolve()
  async function refresh(source: ProviderSource) {
    const next = await discoverModels({ ...source.config, signal })
    const update = publication.then(() => publish(source, next))
    publication = update.catch(() => {})
    await update
  }

  function schedule(source: ProviderSource) {
    if (signal.aborted) return
    source.timer = setTimeout(() => {
      void refresh(source)
        .catch((error) => console.warn(`[openai-compat-provider] Failed to refresh ${source.config.providerID}`, error))
        .finally(() => schedule(source))
    }, source.config.refreshMs)
    source.timer.unref?.()
  }

  for (const source of sources) schedule(source)
  return () => {
    controller.abort()
    for (const source of sources) clearTimeout(source.timer)
  }
}
