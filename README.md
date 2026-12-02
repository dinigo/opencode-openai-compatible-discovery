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
        "apiKey": "{env:LOCAL_LLM_API_KEY}"
      }
    }
  ]
}
```

`baseURL` is required. `apiKey` is optional; when provided, it is sent as a bearer token to inventory requests.
The endpoint should return OpenAI-compatible model records from `GET <baseURL>/models`. Temporary discovery failures
keep the last successfully published inventory. The plugin refreshes every minute. Tool calling defaults to enabled when
the inventory does not specify support; an endpoint can set `capabilities.tools: false` on a model to disable it.

The plugin contributes provider ID `local`, so select a discovered model as `local/<model-id>`.

CI tests the installed package with OpenCode **2.4.3**. The `@latest` entry follows new versions automatically;
use `opencode-openai-compatible-discovery@0.1.0` to pin the first release once published.

## Development

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm pack
npm run test:package -- ./opencode-openai-compatible-discovery-0.1.0.tgz
```

Test a release using the installed package, not only a local linked copy. See the [OpenCode plugin guide](https://opencode.ai/docs/build/plugins)
for the V2 plugin contract and [plugin management](https://opencode.ai/docs/plugins) for install, update, and removal commands.

## Releasing

Use Conventional Commit titles for squash merges (`fix:`, `feat:`, `!` for breaking changes). Release Please proposes
the version and changelog in a PR. Merge that PR after review; GitHub Actions validates the tarball and publishes it
with npm Trusted Publishing. Dependency-only release PRs can merge without review when CI passes. A release mixing
dependency updates and other changes still needs a maintainer. Dependabot major bumps, minor bumps of `0.x` and
lockfile-only transitive updates need review. The npm package does not ship the repository lockfile.

### One-time setup

1. Enable squash merges, auto-merge, Dependabot alerts and security updates in GitHub. Protect `main` with a required PR
   and strict, up-to-date `Validate package` status check from GitHub Actions. Do not globally require human approvals
   or give the release app bypass permissions: automatic merges must be able to pass the same checks.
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
