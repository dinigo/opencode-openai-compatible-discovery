import type { DiscoverySnapshot } from "./discovery.ts"

export interface RefreshLifecycleOptions {
  signal: AbortSignal
  intervalMs: number
  load: () => Promise<DiscoverySnapshot>
  shouldPublish: (next: DiscoverySnapshot) => boolean
  publish: (next: DiscoverySnapshot) => Promise<void>
  onError: (error: unknown) => void
}

export function snapshotsDiffer(current: DiscoverySnapshot, next: DiscoverySnapshot): boolean {
  return next.available && (!current.available || JSON.stringify(next.models) !== JSON.stringify(current.models))
}

export function startRefreshLifecycle({
  signal,
  intervalMs,
  load,
  shouldPublish,
  publish,
  onError,
}: RefreshLifecycleOptions): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (signal.aborted) return
    timer = setTimeout(() => {
      void refresh().catch(onError).finally(schedule)
    }, intervalMs)
    timer.unref?.()
  }
  const refresh = async () => {
    const next = await load()
    if (signal.aborted || !next.available || !shouldPublish(next)) return
    await publish(next)
  }
  schedule()
  return () => {
    clearTimeout(timer)
  }
}
