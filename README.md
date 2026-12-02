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

| Option         | Default                                         | Description                                                                                  |
| -------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `baseURL`      | None (required per provider)                    | Base URL of the OpenAI-compatible API, including `/v1` if required by the endpoint.          |
| `apiKey`       | None                                            | Optional bearer token for inventory requests.                                                |
| `providerID`   | `local`                                         | Unique provider ID and model prefix (`<providerID>/<model-id>`).                             |
| `providerName` | `Local` for `local`; otherwise the `providerID` | Display name for a new provider. An existing name is preserved unless explicitly overridden. |
| `refreshMs`    | `60000` (60 seconds)                            | Wait after a discovery pass finishes before starting the next one.                           |
| `timeoutMs`    | `3000` (3 seconds)                              | Timeout per discovery HTTP request, including requests to enrich metadata.                   |
| `providers`    | None                                            | Optional array of provider configurations; available only at the top level of `options`.     |

The endpoint should return OpenAI-compatible model records from `GET <baseURL>/models`. Temporary discovery failures
keep the last successfully published inventory. Tool calling defaults to enabled when the inventory does not specify
support; an endpoint can set `capabilities.tools: false` on a model to disable it.

Both `refreshMs` and `timeoutMs` must be integers in milliseconds from `1` to `2147483647`. The first discovery pass
runs immediately.

For multiple endpoints, configure one plugin entry with a `providers` array. Use a unique `providerID` for each
endpoint. If you also keep the top-level `baseURL`, it configures one additional provider. The top-level timing
options apply only to that provider; entries in `providers` use their own values or the defaults.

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
bun pm pack
bun run test:package ./opencode-openai-compatible-discovery-0.1.0.tgz
```

The smoke test requires OpenCode 2.4.3 on `PATH`. In CI, pre-commit runs first with Biome. Unit tests and the
installed-package smoke test run in parallel after it passes. See the [OpenCode plugin guide](https://opencode.ai/docs/build/plugins)
for the V2 plugin contract and [plugin management](https://opencode.ai/docs/plugins) for install, update, and removal commands.

## Releasing

Use Conventional Commit titles for squash merges (`fix:`, `feat:`, `!` for breaking changes). Release Please proposes
the version and changelog in a PR. Merge that PR after review; GitHub Actions validates the tarball and publishes it
with npm Trusted Publishing. The publishing job uses the npm CLI for OIDC and provenance; CI builds the tarball with Bun.
Update dependencies manually when needed; `bun audit` checks the Bun lockfile, including transitive dependencies.

### One-time setup

1. Enable squash merges and use the PR title as the squash commit title. Protect `main` with a required PR and a
   strict, up-to-date `Validate package` status check from GitHub Actions.
2. Install a GitHub App on this repository only, with write permissions for Contents, Issues and Pull requests. Set the
   repository Actions variable `RELEASE_APP_ID` and secret `RELEASE_APP_PRIVATE_KEY`. Keep `NPM_RELEASES_ENABLED` unset
   until bootstrap is complete.
3. On the first green `main` commit, download its `npm-package` CI artifact and publish it once with an authenticated
   npm account and 2FA: `npm publish ./opencode-openai-compatible-discovery-0.1.0.tgz --access public`. Create the
   GitHub release `v0.1.0` on that exact commit to establish the Release Please baseline.
4. Create the GitHub environment `npm`, restricted to `main` and without required reviewers. In the npm package's
   [Trusted Publishing settings](https://docs.npmjs.com/trusted-publishers/), authorize this repository's `release.yml`
   workflow and the `npm` environment, with permission for `npm publish`. Set `NPM_RELEASES_ENABLED=true` once ready.

If GitHub has created a release but npm publication failed, rerun **Release** via `workflow_dispatch` on `main` with
`retry_tag` set to the existing tag. CI repacks and validates that tag before retrying. An already published version
counts as success only if its registry integrity matches the validated tarball.
