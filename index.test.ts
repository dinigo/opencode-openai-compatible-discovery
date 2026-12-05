import assert from "node:assert/strict"
import test from "node:test"
import { type Model, type Plugin, Provider } from "@opencode/plugin"

import { readProviders } from "./configuration.ts"
import { discoverModels } from "./discovery.ts"
import plugin from "./index.ts"
import type { ProviderEditor } from "./registry.ts"

type MockModel = Model.Info & { marker?: string }

interface MockProviderRecord {
  id: string
  name?: string
  package: string
  activation: string
  settings: Record<string, unknown>
  models: Map<string, MockModel>
}

function response(data: unknown, ok = true, headers?: Record<string, string>): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    headers: new Headers(headers),
    async json() {
      return data
    },
  } as Response
}

function providerContext(options: Record<string, unknown> = {}, existingModels: MockModel[] = []) {
  const transforms: Array<(editor: ProviderEditor) => void> = []
  let state = new Map<string, MockProviderRecord>()
  let reloads = 0
  const editor = {
    get(id: string) {
      return state.get(id)
    },
    add(provider: {
      info: { id: string; name: string; package: string; activation: string; settings: Record<string, unknown> }
      models: readonly MockModel[]
    }) {
      state.set(provider.info.id, {
        ...provider.info,
        models: new Map(provider.models.map((model) => [model.id, model])),
      })
    },
    update(id: string, update: (provider: MockProviderRecord) => void) {
      const provider = state.get(id)
      if (provider) update(provider)
    },
    models: {
      set(id: string, models: readonly MockModel[]) {
        const provider = state.get(id)
        if (provider) provider.models = new Map(models.map((model) => [model.id, model]))
      },
    },
  } as unknown as ProviderEditor

  function replay() {
    state = new Map()
    if (existingModels.length > 0) {
      state.set("local", {
        id: "local",
        package: "configured-runtime",
        activation: "disabled",
        settings: { keep: true },
        models: new Map(existingModels.map((model) => [model.id, model])),
      })
    }
    for (const callback of transforms) callback(editor)
  }

  const ctx = {
    options: { baseURL: "http://provider.test/v1", ...options },
    provider: {
      async transform(callback: (editor: ProviderEditor) => void) {
        transforms.push(callback)
        replay()
      },
      async reload() {
        reloads += 1
        replay()
      },
    },
    get state() {
      return state
    },
    get reloads() {
      return reloads
    },
  }
  return ctx
}

function asPluginContext(ctx: ReturnType<typeof providerContext>): Plugin.Context {
  return ctx as unknown as Plugin.Context
}

function getLocal(ctx: ReturnType<typeof providerContext>): MockProviderRecord {
  const local = ctx.state.get("local")
  assert.ok(local, "expected local provider to be registered")
  return local
}

function getModel(ctx: ReturnType<typeof providerContext>, id: string): MockModel {
  const model = getLocal(ctx).models.get(id)
  assert.ok(model, `expected model ${id} to be registered`)
  return model
}

function model(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    model_type: "llm",
    input_modalities: ["text"],
    max_model_len: 8192,
    ...overrides,
  }
}

test("uses independent discovery timing for the top-level provider and array entries", async (t) => {
  const timeouts: number[] = []
  const refreshDelays: number[] = []
  const originalFetch = globalThis.fetch
  const originalTimeout = AbortSignal.timeout
  const originalSetTimeout = globalThis.setTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    AbortSignal.timeout = originalTimeout
    globalThis.setTimeout = originalSetTimeout
  })
  globalThis.fetch = (async () => response({ data: [{ id: "alpha" }] })) as unknown as typeof fetch
  AbortSignal.timeout = (ms) => {
    timeouts.push(ms)
    return new AbortController().signal
  }
  globalThis.setTimeout = ((_callback: () => void, ms: number) => {
    refreshDelays.push(ms)
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout

  const ctx = providerContext({
    refreshMs: 30_000,
    timeoutMs: 5_000,
    providers: [
      { providerID: "team", baseURL: "http://team.test/v1", refreshMs: 120_000, timeoutMs: 10_000 },
      { providerID: "lab", baseURL: "http://lab.test/v1" },
    ],
  })
  const stop = await plugin.setup?.(asPluginContext(ctx))
  if (typeof stop === "function") await stop()

  assert.deepEqual(timeouts, [5_000, 10_000, 3_000])
  assert.deepEqual(refreshDelays, [30_000, 120_000, 60_000])
})

test("rejects invalid discovery timing before starting discovery", () => {
  for (const option of ["refreshMs", "timeoutMs"]) {
    for (const value of [0, -1, 1.5, 2_147_483_648, "3000", null]) {
      assert.throws(
        () => readProviders({ providers: [{ providerID: "team", baseURL: "http://team.test/v1", [option]: value }] }),
        { message: `${option} for provider team must be an integer from 1 to 2147483647 milliseconds` },
      )
    }
  }
})

test("checks normalized provider IDs and keeps configuration local to each provider", () => {
  const team = { baseURL: "http://team.test/v1", providerID: "team" }
  assert.throws(() => readProviders({ ...team, providers: [{ ...team, providerID: " team " }] }), /unique providerID/)
  assert.throws(() => readProviders({ providers: [{ baseURL: " " }] }), /providers\[0\]\.baseURL/)
  assert.throws(() => readProviders({ ...team, includeModels: [" "] }), /includeModels/)
  assert.deepEqual(readProviders({ baseURL: " " }), [])

  const [local, shared] = readProviders({
    baseURL: "http://provider.test/v1/",
    apiKey: "fixture-key",
    includeModels: [],
    providers: [team],
  })
  assert.equal(local.baseURL, "http://provider.test/v1")
  assert.equal(local.includeModels?.size, 0)
  assert.equal(shared.includeModels, undefined)
  assert.equal(shared.apiKey, "")
})

test("removes a discovered model after an authoritative empty refresh", async (t) => {
  let inventory = [model("alpha")]
  let nextTimer: (() => void) | undefined
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () => response({ data: inventory })
  globalThis.setTimeout = ((callback: () => void) => {
    nextTimer = callback
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  assert.deepEqual([...getLocal(ctx).models.keys()], ["alpha"])

  inventory = []
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(ctx.reloads, 1)
  assert.equal(ctx.state.has("local"), false)
})

test("limits discovery to exact configured IDs on startup and refresh", async (t) => {
  let inventory = [model("team/chat"), model("Team/chat"), model("other")]
  let nextTimer: (() => void) | undefined
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
  })
  globalThis.fetch = async () => response({ data: inventory })
  globalThis.setTimeout = ((callback: () => void) => {
    nextTimer = callback
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout

  const configured = { id: "manual", modelID: "manual", providerID: "local" } as unknown as MockModel
  const ctx = providerContext({ includeModels: ["team/chat"] }, [configured])
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  assert.deepEqual([...getLocal(ctx).models.keys()], ["manual", "team/chat"])

  inventory = [model("team/chat"), model("new-excluded-model")]
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ctx.reloads, 0)
  assert.deepEqual([...getLocal(ctx).models.keys()], ["manual", "team/chat"])

  inventory = [model("new-excluded-model")]
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ctx.reloads, 1)
  assert.deepEqual([...getLocal(ctx).models.keys()], ["manual"])
})

test("publishes configured thinking variants for the exact discovered model ID", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    response({
      data: [
        { id: "Qwen-4", reasoning: { efforts: ["medium"] } },
        { id: "qwen-4", reasoning: { efforts: ["medium"] } },
        { id: "disabled", reasoning: { efforts: ["high"] } },
      ],
    }),
  )

  const ctx = providerContext({
    thinking: { "Qwen-4": ["off", "low", "xhigh", "low", "vendor/high"], disabled: [], missing: ["high"] },
  })
  const cleanup = await plugin.setup(asPluginContext(ctx))
  t.after(() => cleanup?.())

  assert.deepEqual(getModel(ctx, "Qwen-4").variants, [
    { id: "off", settings: {}, body: { chat_template_kwargs: { enable_thinking: false } } },
    { id: "low", settings: {}, body: { chat_template_kwargs: { reasoning_effort: "low" } } },
    { id: "xhigh", settings: {}, body: { chat_template_kwargs: { reasoning_effort: "xhigh" } } },
    { id: "vendor/high", settings: {}, body: { chat_template_kwargs: { reasoning_effort: "vendor/high" } } },
  ])
  assert.deepEqual(getModel(ctx, "qwen-4").variants, [{ id: "medium", settings: { reasoningEffort: "medium" } }])
  assert.deepEqual(getModel(ctx, "disabled").variants, [])
  assert.equal(getLocal(ctx).models.has("missing"), false)
})

test("does not invent reasoning variants when optional status discovery fails", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/models/status")) throw new Error("offline")
    return response({ data: [model("reasoner", { owned_by: "omlx" })] })
  }
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.deepEqual(getModel(ctx, "reasoner").variants, [])
})

test("refresh updates discovery-owned models while preserving configured models", async (t) => {
  let inventory = [model("configured", { max_model_len: 100 }), model("managed", { max_model_len: 200 })]
  let nextTimer: (() => void) | undefined
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () => response({ data: inventory })
  globalThis.setTimeout = ((callback: () => void) => {
    nextTimer = callback
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const configured = {
    id: "configured",
    modelID: "configured",
    providerID: "local",
    limit: { context: 99, output: 7 },
    marker: "user-owned",
  } as unknown as MockModel
  const ctx = providerContext({}, [configured])
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.equal(getModel(ctx, "configured").marker, "user-owned")
  assert.equal(getModel(ctx, "managed").limit.context, 200)

  inventory = [model("configured", { max_model_len: 300 }), model("managed", { max_model_len: 400 })]
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(getModel(ctx, "configured").marker, "user-owned")
  assert.equal(getModel(ctx, "configured").limit.context, 99)
  assert.equal(getModel(ctx, "managed").limit.context, 400)
  assert.equal(getLocal(ctx).package, "@opencode/ai/providers/openai-compatible")
  assert.deepEqual(getLocal(ctx).settings, {
    keep: true,
    baseURL: "http://provider.test/v1",
  })
})

test("keeps the last authoritative snapshot when a refresh request fails", async (t) => {
  let requestShouldFail = false
  let nextTimer: (() => void) | undefined
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () => {
    if (requestShouldFail) throw new Error("network down")
    return response({ data: [model("stable")] })
  }
  globalThis.setTimeout = ((callback: () => void) => {
    nextTimer = callback
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  requestShouldFail = true

  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(ctx.reloads, 0)
  assert.deepEqual([...getLocal(ctx).models.keys()], ["stable"])
})

test("classifies capability, limit, and reasoning metadata into the published record", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/models/status")) {
      return response({
        models: [
          {
            id: "base-id",
            model_alias: "qwen",
            profile_api_name: "deep",
            reasoning_levels: ["low", "ui-toggle", "max"],
          },
        ],
      })
    }
    return response({
      data: [
        model("qwen:deep", {
          model_type: "vlm",
          input_modalities: ["text", "image"],
          owned_by: "omlx",
          max_model_len: 32768,
        }),
      ],
    })
  }
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  const published = getModel(ctx, "qwen:deep")

  assert.deepEqual(published.capabilities, {
    tools: true,
    input: ["text", "image"],
    output: ["text"],
  })
  assert.deepEqual(published.limit, { context: 32768, output: 0 })
  assert.deepEqual(published.variants, [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "max", settings: { reasoningEffort: "max" } },
  ])
})

test("discovers standard OpenAI model records with only an id", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () =>
    response({
      data: [{ id: "standard-chat-model" }, { id: "embedding-model", model_type: "embedding" }],
    })
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.deepEqual([...getLocal(ctx).models.keys()], ["standard-chat-model"])
})

test("keeps tool calling available when the inventory omits capability metadata", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () =>
    response({
      data: [{ id: "tools-unspecified" }, { id: "tools-disabled", capabilities: { tools: false } }],
    })
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.equal(getModel(ctx, "tools-unspecified").capabilities.tools, true)
  assert.equal(getModel(ctx, "tools-disabled").capabilities.tools, false)
})

test("filters explicitly typed models whose supplied input modalities exclude text", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () =>
    response({
      data: [
        { id: "text-chat", model_type: "llm", input_modalities: ["text"] },
        { id: "image-only", model_type: "vlm", input_modalities: ["image"] },
      ],
    })
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.deepEqual([...getLocal(ctx).models.keys()], ["text-chat"])
})

test("retries a changed snapshot after provider publication fails", async (t) => {
  let inventory = [model("retry")]
  let nextTimer: (() => void) | undefined
  let rejectReload = true
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const originalWarn = console.warn
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
    console.warn = originalWarn
  })
  globalThis.fetch = async () => response({ data: inventory })
  globalThis.setTimeout = ((callback: () => void) => {
    nextTimer = callback
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = () => {}
  console.warn = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  const reload = ctx.provider.reload
  ctx.provider.reload = async () => {
    if (rejectReload) throw new Error("reload failed")
    return reload()
  }

  inventory = [model("retry", { max_model_len: 16384 })]
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(getModel(ctx, "retry").limit.context, 8192)

  rejectReload = false
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(getModel(ctx, "retry").limit.context, 16384)
})

test("restores a failed publication before publishing another provider's refresh", async (t) => {
  const firstReload = Promise.withResolvers<void>()
  const timers = new Map<number, () => void>()
  let version = "old"
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalWarn = console.warn
  t.after(() => {
    firstReload.resolve()
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    console.warn = originalWarn
  })
  globalThis.fetch = async (url) => response({ data: [model(`${new URL(String(url)).hostname}-${version}`)] })
  globalThis.setTimeout = ((callback: () => void, ms: number) => {
    timers.set(ms, callback)
    return ms as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  console.warn = () => {}

  const ctx = providerContext({
    refreshMs: 100,
    providers: [{ baseURL: "http://team.test/v1", providerID: "team", refreshMs: 200 }],
  })
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  const reload = ctx.provider.reload
  ctx.provider.reload = async () => {
    await reload()
    if (ctx.reloads === 1) {
      await firstReload.promise
      throw new Error("reload failed after replay")
    }
  }

  version = "new"
  timers.get(100)?.()
  timers.get(200)?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ctx.reloads, 1)
  assert.deepEqual([...(ctx.state.get("team")?.models.keys() ?? [])], ["team.test-old"])

  firstReload.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ctx.reloads, 3)
  assert.deepEqual([...getLocal(ctx).models.keys()], ["provider.test-old"])
  assert.deepEqual([...(ctx.state.get("team")?.models.keys() ?? [])], ["team.test-new"])

  timers.get(100)?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([...getLocal(ctx).models.keys()], ["provider.test-new"])
})

test("startup failure is retained until a later authoritative inventory arrives", async (t) => {
  let available = false
  let nextTimer: (() => void) | undefined
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () => {
    if (!available) throw new Error("not running")
    return response({ data: [model("late")] })
  }
  globalThis.setTimeout = ((callback: () => void) => {
    nextTimer = callback
    return 1 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())
  assert.equal(ctx.state.has("local"), false)

  available = true
  nextTimer?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([...getLocal(ctx).models.keys()], ["late"])
})

test("cleanup aborts discovery and clears the refresh timer", async (t) => {
  let observedSignal: AbortSignal | null | undefined
  let clearCalls = 0
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async (_url, options) => {
    observedSignal = options?.signal
    return response({ data: [model("cleanup")] })
  }
  globalThis.setTimeout = (() => 42 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = (timer) => {
    assert.equal(timer, 42 as unknown as ReturnType<typeof setTimeout>)
    clearCalls += 1
  }

  const stop = await plugin.setup(asPluginContext(providerContext()))
  stop?.()

  assert.equal(clearCalls, 1)
  assert.equal(observedSignal?.aborted, true)
})

test("enriches oMLX models with extra /v1/models/status metadata and filters helper/non-chat status entries", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/models/status")) {
      return response({
        data: [
          {
            id: "vlm-raw",
            model_alias: "vision-chat",
            model_type: "vlm",
            max_context_window: 131072,
            max_tokens: 8192,
            reasoning_effort_options: ["low", "high", "off"],
          },
          {
            id: "explicit-efforts",
            max_context_window: 65536,
            max_tokens: 4096,
          },
          {
            id: "helper-model",
            model_type: "llm",
            is_helper: true,
          },
          {
            id: "embed-model",
            model_type: "embedding",
          },
        ],
      })
    }
    return response({
      data: [
        { id: "vision-chat", owned_by: "omlx" },
        { id: "explicit-efforts", owned_by: "omlx", max_model_len: 32768, reasoning: { efforts: ["medium"] } },
        { id: "helper-model", owned_by: "omlx" },
        { id: "embed-model", owned_by: "omlx" },
      ],
    })
  }
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  const models = getLocal(ctx).models
  assert.deepEqual([...models.keys()], ["explicit-efforts", "vision-chat"])

  const vision = getModel(ctx, "vision-chat")
  assert.deepEqual(vision.limit, { context: 131072, output: 8192 })
  assert.deepEqual(vision.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
  assert.deepEqual(vision.variants, [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "high", settings: { reasoningEffort: "high" } },
  ])

  const explicit = getModel(ctx, "explicit-efforts")
  assert.deepEqual(explicit.limit, { context: 32768, output: 4096 })
  assert.deepEqual(explicit.variants, [{ id: "medium", settings: { reasoningEffort: "medium" } }])
})

test("filters non-chat MTPLX models using the inline capability field", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () =>
    response({
      data: [
        { id: "mtplx-qwen38-27b", capability: "chat" },
        { id: "qwen3-embedding", capability: "embedding" },
        { id: "qwen3-reranker", capability: "rerank" },
      ],
    })
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.deepEqual([...getLocal(ctx).models.keys()], ["mtplx-qwen38-27b"])
})

test("extracts inline extended metadata from /v1/models across OpenAI-compatible formats", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async () =>
    response({
      data: [
        {
          id: "openrouter-style",
          context_length: 131072,
          max_output_tokens: 16384,
          architecture: { input_modalities: ["text", "image"] },
        },
        {
          id: "lmstudio-inline",
          type: "llm",
          max_context_length: 65536,
          max_completion_tokens: 4096,
          capabilities: {
            vision: true,
            trained_for_tool_use: false,
            reasoning: { allowed_options: ["low", "high", "off"] },
          },
        },
        {
          id: "array-caps",
          context_window: 32768,
          capabilities: ["vision", "tool_use"],
        },
        {
          id: "typed-embedding",
          type: "embedding",
        },
      ],
    })
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.deepEqual([...getLocal(ctx).models.keys()], ["array-caps", "lmstudio-inline", "openrouter-style"])

  const openrouter = getModel(ctx, "openrouter-style")
  assert.deepEqual(openrouter.limit, { context: 131072, output: 16384 })
  assert.deepEqual(openrouter.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })

  const lmInline = getModel(ctx, "lmstudio-inline")
  assert.deepEqual(lmInline.limit, { context: 65536, output: 4096 })
  assert.deepEqual(lmInline.capabilities, { tools: false, input: ["text", "image"], output: ["text"] })
  assert.deepEqual(lmInline.variants, [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "high", settings: { reasoningEffort: "high" } },
  ])

  const arrayCaps = getModel(ctx, "array-caps")
  assert.deepEqual(arrayCaps.limit, { context: 32768, output: 0 })
  assert.deepEqual(arrayCaps.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
})

test("enriches LM Studio models via /api/v1/models and falls back to /api/v0/models", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href === "http://provider.test/api/v1/models") {
      return response({
        models: [
          {
            key: "qwen-vl",
            type: "llm",
            max_context_length: 131072,
            loaded_instances: [{ id: "inst-1", config: { context_length: 32768 } }],
            capabilities: {
              vision: true,
              trained_for_tool_use: true,
              reasoning: { allowed_options: ["low", "medium", "off"] },
            },
          },
          {
            key: "nomic-embed",
            type: "embedding",
          },
        ],
      })
    }
    return response({ data: [{ id: "qwen-vl" }, { id: "nomic-embed" }] }, true, { server: "LM-Studio" })
  }
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  assert.deepEqual([...getLocal(ctx).models.keys()], ["qwen-vl"])
  const qwen = getModel(ctx, "qwen-vl")
  assert.deepEqual(qwen.limit, { context: 32768, output: 0 })
  assert.deepEqual(qwen.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
  assert.deepEqual(qwen.variants, [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "medium", settings: { reasoningEffort: "medium" } },
  ])
})

test("enriches single-model llama.cpp servers via meta and /props", async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href === "http://provider.test/props") {
      return response({
        default_generation_settings: { n_ctx: 16384 },
        modalities: { vision: true },
      })
    }
    return response({
      data: [{ id: "llama-vision.gguf", owned_by: "llamacpp" }],
    })
  }
  const snapshot = await discoverModels({
    baseURL: "http://provider.test/v1",
    providerID: Provider.ID.make("local"),
    apiKey: "",
    timeoutMs: 3000,
    signal: new AbortController().signal,
  })
  assert.ok(snapshot.available)
  const [llama] = snapshot.models
  assert.equal(llama.id, "llama-vision.gguf")
  assert.deepEqual(llama.limit, { context: 16384, output: 0 })
  assert.deepEqual(llama.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
})

test("selecting one model does not make a multi-model llama.cpp catalogue eligible for /props", async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  const requests: string[] = []
  globalThis.fetch = async (url) => {
    requests.push(String(url))
    return response({ data: [{ id: "chat.gguf", owned_by: "llamacpp" }, { id: "other.gguf" }] })
  }

  const snapshot = await discoverModels({
    baseURL: "http://provider.test/v1",
    providerID: Provider.ID.make("local"),
    apiKey: "",
    timeoutMs: 3000,
    signal: new AbortController().signal,
    includeModels: new Set(["chat.gguf"]),
  })
  assert.ok(snapshot.available)
  assert.deepEqual(
    snapshot.models.map(({ id }) => id),
    ["chat.gguf"],
  )
  assert.deepEqual(requests, ["http://provider.test/v1/models"])
})

test("falls back to LM Studio /api/v0/models when /api/v1/models returns 404", async (t) => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  })
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href === "http://provider.test/api/v1/models") {
      return response({}, false)
    }
    if (href === "http://provider.test/api/v0/models") {
      return response({
        data: [
          {
            id: "gemma-vlm",
            type: "vlm",
            max_context_length: 131072,
            loaded_context_length: 8192,
            capabilities: ["vision", "tool_use"],
          },
        ],
      })
    }
    return response({ data: [{ id: "gemma-vlm" }] }, true, { server: "LM-Studio" })
  }
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout
  globalThis.clearTimeout = () => {}

  const ctx = providerContext()
  const stop = await plugin.setup(asPluginContext(ctx))
  t.after(() => stop?.())

  const gemma = getModel(ctx, "gemma-vlm")
  assert.deepEqual(gemma.limit, { context: 8192, output: 0 })
  assert.deepEqual(gemma.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
})
