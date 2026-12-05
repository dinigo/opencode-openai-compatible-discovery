# OpenCode OpenAI-Compatible Model Discovery

Discover chat models from an OpenAI-compatible `/v1/models` endpoint and add them to OpenCode V2. Built-in metadata
adapters read inline extended fields from `/v1/models` (vLLM, SGLang, MTPLX, OpenRouter, llama.cpp `meta`, etc.) and
optionally enrich models from native server endpoints when detected (oMLX `/v1/models/status`, LM Studio
`/api/v1/models` & `/api/v0/models`, and single-model llama.cpp `/props`).

OpenCode includes native discovery for LM Studio and Ollama. Use this plugin for other compatible endpoints or when
you need the extra oMLX reasoning metadata.

## Install

```sh
opencode plugin add opencode-openai-compatible-discovery@latest
```

Then configure the endpoint in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-openai-compatible-discovery@latest",
      "options": {
        "baseURL": "http://127.0.0.1:8001/v1",
        "apiKey": "{env:LOCAL_LLM_API_KEY}",
        "refreshMs": 30000,
        "timeoutMs": 5000
      }
    }
  ]
}
```

| Option          | Default                                         | Description                                                                                  |
| --------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `baseURL`       | None (required per provider)                    | Base URL of the OpenAI-compatible API, including `/v1` if required by the endpoint.          |
| `apiKey`        | None                                            | Optional bearer token for inventory requests.                                                |
| `providerID`    | `local`                                         | Unique provider ID and model prefix (`<providerID>/<model-id>`).                             |
| `providerName`  | `Local` for `local`; otherwise the `providerID` | Display name for a new provider. An existing name is preserved unless explicitly overridden. |
| `includeModels` | All discoverable chat models                    | Optional list of exact model IDs to discover for this provider.                              |
| `thinking`      | Use discovered variants                         | Optional map from exact model IDs to lists of thinking variants.                             |
| `refreshMs`     | `60000` (60 seconds)                            | Wait after a discovery pass finishes before starting the next one.                           |
| `timeoutMs`     | `3000` (3 seconds)                              | Timeout per discovery HTTP request, including requests to enrich metadata.                   |
| `providers`     | None                                            | Optional array of provider configurations; available only at the top level of `options`.     |

The endpoint should return OpenAI-compatible model records from `GET <baseURL>/models`. Temporary discovery failures
keep the last successfully published inventory. Tool calling defaults to enabled when the inventory does not specify
support; an endpoint can set `capabilities.tools: false` on a model to disable it.

Use `includeModels` to limit which models from a shared endpoint appear in OpenCode. IDs are case-sensitive and
match the `id` returned by `/models`, without an added provider prefix. An empty list discovers no models and leaves
manually configured models alone. The filter applies on startup and on every refresh.

Use `thinking` when an endpoint accepts thinking controls but does not advertise them. For example, add this to the
plugin options for the oMLX endpoint:

```jsonc
"thinking": {
  "Qwen-4": ["off", "low", "high", "xhigh"]
}
```

For each listed model, this replaces the discovered variants. `off` sends
`chat_template_kwargs.enable_thinking: false`; every other variant sends its name as
`chat_template_kwargs.reasoning_effort`. Use an empty list to suppress variants for a model. This setting applies only
to models discovered by the plugin for that endpoint; it does not add models or change explicitly configured models.

Both `refreshMs` and `timeoutMs` must be integers in milliseconds from `1` to `2147483647`. The first discovery pass
runs immediately.

For multiple endpoints, configure one plugin entry with a `providers` array. Use a unique `providerID` for each
endpoint. If you also keep the top-level `baseURL`, it configures one additional provider. The top-level filter and
timing options and `thinking` apply only to that provider; entries in `providers` use their own values or the defaults.

```jsonc
{
  "plugins": [
    {
      "package": "opencode-openai-compatible-discovery@latest",
      "options": {
        "providers": [
          {
            "providerID": "workstation",
            "providerName": "Workstation",
            "baseURL": "http://127.0.0.1:8001/v1"
          },
          {
            "providerID": "team-llm",
            "providerName": "Team models",
            "baseURL": "https://llm.example.com/v1",
            "apiKey": "{env:TEAM_LLM_API_KEY}",
            "includeModels": ["team/general-chat", "team/coding"],
            "refreshMs": 120000,
            "timeoutMs": 10000
          }
        ]
      }
    }
  ]
}
```

CI tests the installed package with OpenCode **2.4.3**. The `@latest` entry follows new versions automatically;
use `opencode-openai-compatible-discovery@0.1.0` to pin the first release once published.

## Development

```sh
bun install --frozen-lockfile
pre-commit run --all-files
bun test
npm pack
bun run test:package ./opencode-openai-compatible-discovery-0.1.0.tgz
```

The smoke test requires OpenCode 2.4.3 on `PATH`. Start each change on a new branch from up-to-date `main` and submit
it through a PR. On the PR, pre-commit runs first with Biome. Unit tests and the installed-package smoke test run in
parallel after it passes. See the [OpenCode plugin guide](https://opencode.ai/docs/build/plugins)
for the V2 plugin contract and [plugin management](https://opencode.ai/docs/plugins) for install, update, and removal commands.

## Releasing

Once enabled, each update to `main` triggers [semantic-release](https://semantic-release.org/). Use [Conventional
Commits](https://www.conventionalcommits.org/) for commit messages and PR titles so squash merges preserve the type.
Use `feat`, `fix`, `perf`, or `revert` for changes to the published plugin; these trigger a patch release. CI-only
(`ci`), documentation (`docs`), test-only (`test`), and maintenance (`chore`) changes do not bump the version.
If several merges land before a release runs, semantic-release can publish them together from the latest `main` commit.
Semantic-release creates the version tag, publishes via npm Trusted Publishing, and creates the GitHub release.
Tests and the smoke check run on the PR. Semantic-release updates the package version for publishing without committing
a version bump. Update dependencies manually when needed; `bun audit` checks the Bun lockfile, including transitive
dependencies.

The original `v0.1.0` GitHub release already records the first npm publication and is the versioning baseline.

### One-time setup

1. Protect `main` with a required PR and the `Validate package` status check from GitHub Actions. Require branches to be
   up to date before merging and disallow bypasses.
2. Use the GitHub environment `npm`, restricted to `main` and without required reviewers. In the npm package's
   [Trusted Publishing settings](https://docs.npmjs.com/trusted-publishers/), authorize this repository's `release.yml`
   workflow and the `npm` environment, with permission for `npm publish`. Set `NPM_RELEASES_ENABLED=true` once ready,
   and publish the next version within two days to validate the trusted publisher configuration.

If the run fails before creating a tag, rerun **Release** on `main`. If a tag was created, check npm and GitHub Releases
before retrying: semantic-release uses existing tags to decide which changes have already been released.
