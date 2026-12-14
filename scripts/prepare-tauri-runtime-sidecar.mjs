import { cp, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(root, 'apps', 'studio', 'src-tauri', 'runtime-sidecar')

const run = (command, args) => new Promise((resolve, reject) => {
  const env = {
    ...process.env,
    // The pnpm 11.19 lockfile policy verifier checks every workspace entry.
    // Keep the verification enabled while preventing transient registry sockets
    // from timing out the production sidecar build on this workspace.
    PNPM_CONFIG_NETWORK_CONCURRENCY: process.env.PNPM_CONFIG_NETWORK_CONCURRENCY ?? '32',
    PNPM_CONFIG_FETCH_TIMEOUT: process.env.PNPM_CONFIG_FETCH_TIMEOUT ?? '300000',
    PNPM_CONFIG_FETCH_RETRIES: process.env.PNPM_CONFIG_FETCH_RETRIES ?? '4',
    // pnpm 11's non-legacy deploy requires injected workspace dependencies to
    // produce a self-contained deployment graph.
    PNPM_CONFIG_INJECT_WORKSPACE_PACKAGES: 'true'
  }
  const child = process.platform === 'win32' && command === 'pnpm'
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `pnpm --filter @narrative-os/runtime deploy ${args[3]} --prod --node-linker=hoisted`], { cwd: root, stdio: 'inherit', env })
    : spawn(command, args, { cwd: root, stdio: 'inherit', env })
  child.once('error', reject)
  child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)))
})

await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })

// Use an isolated, hoisted deploy so dependencies do not resolve through
// source-workspace junctions or exceed NSIS's Windows path limit in .pnpm paths.
await run('pnpm', ['--filter', '@narrative-os/runtime', 'deploy', 'apps/studio/src-tauri/runtime-sidecar', '--prod', '--node-linker=hoisted'])
await cp(process.execPath, join(output, process.platform === 'win32' ? 'node.exe' : 'node'))

const entry = join(output, 'dist', 'main.js')
await stat(entry)

let longestWindowsPath = ''
const inspectSidecarTree = async (directory) => {
  for (const child of await readdir(directory, { withFileTypes: true })) {
    const childPath = join(directory, child.name)
    if (child.isSymbolicLink()) {
      throw new Error(`RUNTIME_SIDECAR_UNEXPECTED_LINK: ${childPath}`)
    }
    if (child.isDirectory()) {
      await inspectSidecarTree(childPath)
    } else if (child.isFile() && childPath.length > longestWindowsPath.length) {
      longestWindowsPath = childPath
    }
  }
}
await inspectSidecarTree(output)
if (process.platform === 'win32' && longestWindowsPath.length > 259) {
  throw new Error(`RUNTIME_SIDECAR_PATH_EXCEEDS_NSIS_LIMIT (${longestWindowsPath.length}): ${longestWindowsPath}`)
}

for (const dependency of ['contracts', 'kernel', 'storage-sqlite', 'agent-adapter']) {
  const dependencyPath = await realpath(join(output, 'node_modules', '@narrative-os', dependency))
  const relativeDependencyPath = relative(output, dependencyPath)
  if (relativeDependencyPath === '..' || relativeDependencyPath.startsWith(`..${sep}`) || isAbsolute(relativeDependencyPath)) {
    throw new Error(`RUNTIME_SIDECAR_WORKSPACE_LINK_ESCAPES_OUTPUT: @narrative-os/${dependency} -> ${dependencyPath}`)
  }
}
