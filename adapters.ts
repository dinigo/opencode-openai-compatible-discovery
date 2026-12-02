export interface RawModelEntry {
  id?: unknown
  owned_by?: unknown
  model_type?: unknown
  type?: unknown
  capability?: unknown
  input_modalities?: unknown
  architecture?: {
    input_modalities?: unknown
  } | null
  max_model_len?: unknown
  context_length?: unknown
  max_context_length?: unknown
  context_window?: unknown
  max_context_len?: unknown
  max_tokens?: unknown
  max_output_tokens?: unknown
  max_completion_tokens?: unknown
  meta?: {
    n_ctx?: unknown
    n_ctx_train?: unknown
  } | null
  capabilities?: unknown
  reasoning?: unknown
}

export interface NormalizedModelMetadata {
  isChat?: boolean
  supportsImages?: boolean
  supportsTools?: boolean
  contextLimit?: number
  outputLimit?: number
  reasoningEfforts?: readonly string[]
}

export type JSONResult = { available: true; data: unknown; headers: Headers } | { available: false; reason: string }

export interface AdapterFetchContext {
  baseURL: string
  headers: Headers
  loadJSON: (url: string) => Promise<JSONResult>
}

export interface ModelMetadataAdapter {
  readonly name: string
  matches(entries: readonly RawModelEntry[], headers: Headers): boolean
  extract?(entry: RawModelEntry): NormalizedModelMetadata
  enrich?(
    entries: readonly RawModelEntry[],
    ctx: AdapterFetchContext,
  ): Promise<ReadonlyMap<string, NormalizedModelMetadata>>
}

const DEFAULT_EFFORTS = ["low", "medium", "high"] as const
const REASONING_EFFORTS = new Set<string>(["none", "minimal", ...DEFAULT_EFFORTS, "xhigh", "max"])
const CHAT_MODEL_TYPES = new Set(["llm", "vlm", "chat"])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function positiveInteger(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value
  }
  return undefined
}

function serverOriginBase(baseURL: string): string {
  return baseURL.replace(/\/v1$/i, "")
}

function filterNamedEfforts(values: readonly unknown[]): string[] {
  return values.filter((effort): effort is string => typeof effort === "string" && REASONING_EFFORTS.has(effort))
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === "string")
}

function readInputModalities(entry: RawModelEntry): string[] | undefined {
  return stringArray(entry.input_modalities) ?? stringArray(entry.architecture?.input_modalities)
}

function extractInlineMetadata(entry: RawModelEntry): NormalizedModelMetadata {
  const metadata: NormalizedModelMetadata = {}

  const modalities = readInputModalities(entry)
  if (modalities && !modalities.includes("text")) {
    metadata.isChat = false
  } else if (typeof entry.capability === "string") {
    metadata.isChat = entry.capability === "chat"
  } else {
    const modelType =
      typeof entry.model_type === "string" ? entry.model_type : typeof entry.type === "string" ? entry.type : undefined
    if (modelType !== undefined) {
      metadata.isChat = CHAT_MODEL_TYPES.has(modelType)
    }
  }

  const rawModelType =
    typeof entry.model_type === "string" ? entry.model_type : typeof entry.type === "string" ? entry.type : undefined
  const capArray = stringArray(entry.capabilities)
  const capObject = !Array.isArray(entry.capabilities) && isRecord(entry.capabilities) ? entry.capabilities : undefined

  if (
    rawModelType === "vlm" ||
    modalities?.includes("image") === true ||
    capObject?.vision === true ||
    capArray?.some((cap) => cap === "vision" || cap === "image" || cap === "multimodal") === true
  ) {
    metadata.supportsImages = true
  }

  if (typeof capObject?.tools === "boolean") {
    metadata.supportsTools = capObject.tools
  } else if (typeof capObject?.trained_for_tool_use === "boolean") {
    metadata.supportsTools = capObject.trained_for_tool_use
  }

  const meta = isRecord(entry.meta) ? entry.meta : undefined
  const contextLimit = positiveInteger(
    entry.max_model_len,
    entry.context_length,
    entry.max_context_length,
    entry.context_window,
    entry.max_context_len,
    meta?.n_ctx,
    meta?.n_ctx_train,
  )
  if (contextLimit !== undefined) metadata.contextLimit = contextLimit

  const outputLimit = positiveInteger(entry.max_tokens, entry.max_output_tokens, entry.max_completion_tokens)
  if (outputLimit !== undefined) metadata.outputLimit = outputLimit

  if (isRecord(entry.reasoning) && Array.isArray(entry.reasoning.efforts)) {
    metadata.reasoningEfforts = entry.reasoning.efforts.filter(
      (effort): effort is string => typeof effort === "string" && effort.trim().length > 0,
    )
  } else if (isRecord(capObject?.reasoning) && Array.isArray(capObject.reasoning.allowed_options)) {
    metadata.reasoningEfforts = filterNamedEfforts(capObject.reasoning.allowed_options)
  }

  return metadata
}

export const genericAdapter: ModelMetadataAdapter = {
  name: "generic",
  matches: () => true,
  extract: extractInlineMetadata,
}

interface RawOmlxStatusModel {
  id?: unknown
  model_alias?: unknown
  profile_api_name?: unknown
  model_type?: unknown
  engine_type?: unknown
  is_helper?: unknown
  max_context_window?: unknown
  max_tokens?: unknown
  reasoning_levels?: unknown
  reasoning_effort_options?: unknown
  reasoning_efforts?: unknown
}

function indexOmlxStatus(statusModels: readonly RawOmlxStatusModel[]): Map<string, RawOmlxStatusModel> {
  const indexed = new Map<string, RawOmlxStatusModel>()
  for (const model of statusModels) {
    if (typeof model?.id !== "string") continue
    indexed.set(model.id, model)
    if (typeof model.model_alias !== "string" || !model.model_alias) continue
    const alias =
      typeof model.profile_api_name === "string" && model.profile_api_name
        ? `${model.model_alias}:${model.profile_api_name}`
        : model.model_alias
    indexed.set(alias, model)
  }
  return indexed
}

function omlxStatusReasoning(status: RawOmlxStatusModel | undefined): string[] {
  // oMLX exposes chat UI stops separately from its OpenAI-compatible inventory.
  // Ignore UI on/off switches: they are not named effort levels.
  if (Array.isArray(status?.reasoning_levels)) {
    return filterNamedEfforts(status.reasoning_levels)
  }
  if (Array.isArray(status?.reasoning_effort_options)) {
    return filterNamedEfforts(status.reasoning_effort_options)
  }
  if (status?.reasoning_efforts === null) return []
  if (Array.isArray(status?.reasoning_efforts) && status.reasoning_efforts.length > 0) {
    return status.reasoning_efforts.filter(
      (effort): effort is string => typeof effort === "string" && effort.trim().length > 0,
    )
  }
  return [...DEFAULT_EFFORTS]
}

export const omlxAdapter: ModelMetadataAdapter = {
  name: "omlx",
  matches(entries, headers) {
    const server = `${headers.get("server") ?? ""} ${headers.get("x-powered-by") ?? ""}`.toLowerCase()
    return server.includes("omlx") || entries.some((entry) => entry?.owned_by === "omlx")
  },
  async enrich(entries, ctx) {
    const result = await ctx.loadJSON(`${ctx.baseURL}/models/status`)
    if (!result.available || !isRecord(result.data)) return new Map()
    const rawList = Array.isArray(result.data.models)
      ? result.data.models
      : Array.isArray(result.data.data)
        ? result.data.data
        : undefined
    if (!rawList) return new Map()

    const indexed = indexOmlxStatus(rawList as RawOmlxStatusModel[])
    const enriched = new Map<string, NormalizedModelMetadata>()

    for (const entry of entries) {
      if (typeof entry?.id !== "string") continue
      const status = indexed.get(entry.id)
      const metadata: NormalizedModelMetadata = {}

      if (status?.is_helper === true) {
        metadata.isChat = false
      } else {
        const modelType =
          typeof status?.model_type === "string"
            ? status.model_type
            : typeof status?.engine_type === "string"
              ? status.engine_type
              : undefined
        if (modelType !== undefined) {
          metadata.isChat = CHAT_MODEL_TYPES.has(modelType)
          if (modelType === "vlm") metadata.supportsImages = true
        }
      }

      const contextLimit = positiveInteger(status?.max_context_window)
      if (contextLimit !== undefined) metadata.contextLimit = contextLimit

      const outputLimit = positiveInteger(status?.max_tokens)
      if (outputLimit !== undefined) metadata.outputLimit = outputLimit

      if (entry.owned_by === "omlx") {
        metadata.reasoningEfforts = omlxStatusReasoning(status)
      }

      enriched.set(entry.id, metadata)
    }

    return enriched
  },
}

function parseLmStudioModels(data: unknown): Map<string, NormalizedModelMetadata> | undefined {
  if (!isRecord(data)) return undefined
  const rawModels = Array.isArray(data.models) ? data.models : Array.isArray(data.data) ? data.data : undefined
  if (!rawModels) return undefined

  const enriched = new Map<string, NormalizedModelMetadata>()
  for (const item of rawModels) {
    if (!isRecord(item)) continue
    const id = typeof item.key === "string" ? item.key : typeof item.id === "string" ? item.id : undefined
    if (!id) continue

    const metadata: NormalizedModelMetadata = {}
    if (typeof item.type === "string") {
      metadata.isChat = CHAT_MODEL_TYPES.has(item.type)
      if (item.type === "vlm") metadata.supportsImages = true
    }

    let loadedContext: number | undefined
    if (Array.isArray(item.loaded_instances)) {
      for (const instance of item.loaded_instances) {
        if (!isRecord(instance) || !isRecord(instance.config)) continue
        const ctxLen = positiveInteger(instance.config.context_length)
        if (ctxLen !== undefined) {
          loadedContext = loadedContext === undefined ? ctxLen : Math.max(loadedContext, ctxLen)
        }
      }
    }
    const contextLimit = positiveInteger(loadedContext, item.loaded_context_length, item.max_context_length)
    if (contextLimit !== undefined) metadata.contextLimit = contextLimit

    const capArray = stringArray(item.capabilities)
    const capObject = !Array.isArray(item.capabilities) && isRecord(item.capabilities) ? item.capabilities : undefined
    if (capObject?.vision === true || capArray?.some((cap) => cap === "vision" || cap === "image") === true) {
      metadata.supportsImages = true
    }
    if (typeof capObject?.trained_for_tool_use === "boolean") {
      metadata.supportsTools = capObject.trained_for_tool_use
    }
    if (isRecord(capObject?.reasoning) && Array.isArray(capObject.reasoning.allowed_options)) {
      metadata.reasoningEfforts = filterNamedEfforts(capObject.reasoning.allowed_options)
    }

    enriched.set(id, metadata)
  }
  return enriched
}

export const lmStudioAdapter: ModelMetadataAdapter = {
  name: "lm-studio",
  matches(entries, headers) {
    const server = `${headers.get("server") ?? ""} ${headers.get("x-powered-by") ?? ""}`.toLowerCase()
    if (server.includes("lm-studio") || server.includes("lm studio") || server.includes("lmstudio")) return true
    return entries.some(
      (entry) =>
        typeof entry?.owned_by === "string" &&
        (entry.owned_by.toLowerCase().includes("lmstudio") || entry.owned_by.toLowerCase().includes("lm-studio")),
    )
  },
  async enrich(_entries, ctx) {
    const origin = serverOriginBase(ctx.baseURL)
    const v1 = await ctx.loadJSON(`${origin}/api/v1/models`)
    if (v1.available) {
      const parsed = parseLmStudioModels(v1.data)
      if (parsed && parsed.size > 0) return parsed
    }
    const v0 = await ctx.loadJSON(`${origin}/api/v0/models`)
    if (v0.available) {
      const parsed = parseLmStudioModels(v0.data)
      if (parsed && parsed.size > 0) return parsed
    }
    return new Map()
  },
}

export const llamaCppAdapter: ModelMetadataAdapter = {
  name: "llama.cpp",
  matches(entries, headers) {
    const server = (headers.get("server") ?? "").toLowerCase()
    if (server.includes("llama-cpp") || server.includes("llama.cpp") || server.includes("llama-server")) return true
    return entries.some((entry) => entry?.owned_by === "llamacpp" || isRecord(entry?.meta))
  },
  async enrich(entries, ctx) {
    // /props describes a single loaded model; only apply it when there is one model in the catalogue.
    if (entries.length !== 1 || typeof entries[0]?.id !== "string") return new Map()
    const origin = serverOriginBase(ctx.baseURL)
    const result = await ctx.loadJSON(`${origin}/props`)
    if (!result.available || !isRecord(result.data)) return new Map()

    const metadata: NormalizedModelMetadata = {}
    const defaults = isRecord(result.data.default_generation_settings)
      ? result.data.default_generation_settings
      : undefined
    const params = isRecord(defaults?.params) ? defaults.params : undefined
    const contextLimit = positiveInteger(defaults?.n_ctx, params?.n_ctx)
    if (contextLimit !== undefined) metadata.contextLimit = contextLimit

    const modalities = isRecord(result.data.modalities) ? result.data.modalities : undefined
    if (modalities?.vision === true) metadata.supportsImages = true

    return new Map([[entries[0].id, metadata]])
  },
}

export const SPECIALIZED_ADAPTERS: readonly ModelMetadataAdapter[] = [omlxAdapter, lmStudioAdapter, llamaCppAdapter]

export function mergeMetadata(
  inline: NormalizedModelMetadata,
  enrichment: NormalizedModelMetadata | undefined,
): NormalizedModelMetadata {
  if (!enrichment) return inline
  return {
    // Explicit non-chat classification from enrichment (e.g. oMLX is_helper or embedding status) excludes the model.
    isChat: inline.isChat === false || enrichment.isChat === false ? false : (inline.isChat ?? enrichment.isChat),
    supportsImages: inline.supportsImages ?? enrichment.supportsImages,
    supportsTools: inline.supportsTools ?? enrichment.supportsTools,
    contextLimit: inline.contextLimit ?? enrichment.contextLimit,
    outputLimit: inline.outputLimit ?? enrichment.outputLimit,
    reasoningEfforts: inline.reasoningEfforts ?? enrichment.reasoningEfforts,
  }
}
