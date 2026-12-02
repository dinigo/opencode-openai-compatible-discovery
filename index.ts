/** OpenCode V2 discovery for a local OpenAI-compatible model inventory. */
import { Plugin } from "@opencode/plugin"
import { readProviders } from "./configuration.ts"
import { startPublication } from "./publication.ts"

export default Plugin.define({
  id: "openai-compat-provider",
  async setup(ctx) {
    const providers = readProviders(ctx.options ?? {})
    if (providers.length > 0) return startPublication(providers, ctx.provider)
  },
})
