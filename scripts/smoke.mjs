import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const name = "opencode-openai-compatible-discovery"
const token = "fixture-key"
const fixtures = [
  { path: "/v1", id: "local", name: "Local", model: "packaged-discovery-smoke" },
  { path: "/team/v1", id: "team-llm", name: "Team models", model: "shared-model", includeModels: ["shared-model"] },
  { path: "/lab/v1", id: "lab-llm", name: "lab-llm", model: "shared-model" },
]
const [local] = fixtures
const root = await mkdtemp(join(tmpdir(), "opencode-plugin-smoke-"))
const inventory = createServer((request, response) => {
  const fixture = fixtures.find(({ path }) => request.url === `${path}/models`)
  if (!fixture || request.headers.authorization !== `Bearer ${token}`) {
    response.writeHead(401).end()
    return
  }
  response.writeHead(200, { "content-type": "application/json" })
  response.end(JSON.stringify({ data: [{ id: fixture.model }, { id: "extra-model" }] }))
})

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  })
}

let host
let exited
let logs = ""
try {
  assert(process.argv[2], "Pass the npm pack archive as the first argument")
  const archive = resolve(process.argv[2])
  execFileSync("bun", ["add", "--ignore-scripts", archive], {
    cwd: root,
    stdio: "inherit",
  })
  const inventoryPort = await listen(inventory)
  const listenPort = createServer()
  const port = await listen(listenPort)
  await new Promise((resolve, reject) => listenPort.close((error) => (error ? reject(error) : resolve())))
  await writeFile(
    join(root, "opencode.json"),
    JSON.stringify({
      plugins: [
        {
          package: `./node_modules/${name}`,
          options: {
            baseURL: `http://127.0.0.1:${inventoryPort}/v1`,
            apiKey: token,
            refreshMs: 250,
            thinking: { [local.model]: ["off", "low"] },
            providers: fixtures.slice(1).map(({ path, id, name, includeModels }) => ({
              baseURL: `http://127.0.0.1:${inventoryPort}${path}`,
              apiKey: token,
              providerID: id,
              includeModels,
              ...(name !== id ? { providerName: name } : {}),
            })),
          },
        },
      ],
    }),
  )
  host = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: root,
    env: {
      ...process.env,
      HOME: root,
      OPENCODE_PASSWORD: token,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_DATA_HOME: join(root, "data"),
      XDG_STATE_HOME: join(root, "state"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  host.on("error", (error) => {
    logs += String(error)
  })
  exited = new Promise((resolve) => host.once("close", resolve))
  for (const stream of [host.stdout, host.stderr])
    stream.on("data", (text) => {
      logs = (logs + text).slice(-6000)
    })

  const request = (path) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { authorization: `Basic ${Buffer.from(`opencode:${token}`).toString("base64")}` },
      signal: AbortSignal.timeout(2000),
    }).catch(() => undefined)
  async function waitForRegistry(matches, description) {
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline && host.exitCode === null) {
      const [modelResponse, providerResponse] = await Promise.all([request("/api/model"), request("/api/provider")])
      if (modelResponse?.ok && providerResponse?.ok) {
        const { data: models } = await modelResponse.json()
        const { data: providers } = await providerResponse.json()
        if (matches(models, providers)) return
      }
      await delay(500)
    }
    assert.fail(`Packaged plugin did not ${description}\n${logs}`)
  }

  await waitForRegistry(
    (models, providers) =>
      fixtures.every(
        ({ id, name, model, includeModels }) =>
          providers.some((entry) => entry.id === id && entry.name === name) &&
          models.some((entry) => entry.providerID === id && entry.id === model) &&
          models.some((entry) => entry.providerID === id && entry.id === "extra-model") === !includeModels,
      ) &&
      models.some(
        ({ providerID, id, variants }) =>
          providerID === local.id &&
          id === local.model &&
          variants?.some(
            (variant) => variant.id === "off" && variant.body?.chat_template_kwargs?.enable_thinking === false,
          ) &&
          variants?.some(
            (variant) => variant.id === "low" && variant.body?.chat_template_kwargs?.reasoning_effort === "low",
          ),
      ),
    "register the expected providers and models",
  )

  const previousModel = local.model
  local.model = "refreshed-model"
  await waitForRegistry(
    (models) =>
      models.some((entry) => entry.providerID === local.id && entry.id === local.model) &&
      !models.some((entry) => entry.providerID === local.id && entry.id === previousModel),
    "replace the old local model on refresh",
  )
  console.log(`OpenCode discovered providers and refreshed ${local.id}/${local.model} from the installed tarball`)
} finally {
  if (host) {
    host.kill("SIGKILL")
    await exited
  }
  inventory.close()
  await rm(root, { recursive: true, force: true })
}
