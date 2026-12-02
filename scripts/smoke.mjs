import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const name = "opencode-openai-compatible-discovery"
const model = "packaged-discovery-smoke"
const token = "fixture-key"
const root = await mkdtemp(join(tmpdir(), "opencode-plugin-smoke-"))
const inventory = createServer((request, response) => {
  if (request.url !== "/v1/models" || request.headers.authorization !== `Bearer ${token}`) {
    response.writeHead(401).end()
    return
  }
  response.writeHead(200, { "content-type": "application/json" })
  response.end(JSON.stringify({ data: [{ id: model }] }))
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
          options: { baseURL: `http://127.0.0.1:${inventoryPort}/v1`, apiKey: token },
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

  const deadline = Date.now() + 45_000
  let discovered = false
  while (Date.now() < deadline && host.exitCode === null) {
    const response = await fetch(`http://127.0.0.1:${port}/api/model`, {
      headers: { authorization: `Basic ${Buffer.from(`opencode:${token}`).toString("base64")}` },
      signal: AbortSignal.timeout(2000),
    }).catch(() => undefined)
    if (response?.ok) {
      const { data: models } = await response.json()
      if (models?.some((entry) => entry.providerID === "local" && entry.id === model)) {
        discovered = true
        break
      }
    }
    await delay(500)
  }
  assert(discovered, `Packaged plugin did not contribute ${model}\n${logs}`)
  console.log(`OpenCode discovered local/${model} from the installed tarball`)
} finally {
  if (host) {
    host.kill("SIGKILL")
    await exited
  }
  inventory.close()
  await rm(root, { recursive: true, force: true })
}
