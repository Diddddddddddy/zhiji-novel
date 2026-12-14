import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'packages/agent-adapter/package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const names = ['pi-ai', 'pi-agent-core', 'pi-coding-agent'].map(name => `@earendil-works/${name}`);
const versions = names.map(name => {
  const pinned = manifest.dependencies[name];
  if (!/^\d+\.\d+\.\d+$/.test(pinned)) throw new Error(`${name}: an exact version is required`);
  const localPath = join(dirname(manifestPath), 'node_modules', name, 'package.json');
  const hoistedPath = join(root, 'node_modules', name, 'package.json');
  const pkgPath = existsSync(localPath) ? localPath : hoistedPath;
  const installed = JSON.parse(readFileSync(pkgPath, 'utf8'));
  if (installed.name !== name || installed.version !== pinned) throw new Error(`${name}: installed ${installed.version}, pinned ${pinned}`);
  return pinned;
});
if (new Set(versions).size !== 1) throw new Error('The core Pi packages must use the same exact version');
const source = readFileSync(join(root, 'packages/agent-adapter/src/adapter/pi-runtime.ts'), 'utf8');
if (!source.includes(`PI_RUNTIME_VERSION = "${versions[0]}"`)) throw new Error('PI_RUNTIME_VERSION differs from installed dependencies');
console.log(`Pi dependency identity verified: ${versions[0]} (core packages)`);
if (!process.argv.includes('--check-only')) {
  const commands = [
    ['node_modules/typescript/bin/tsc', '-b', 'packages/contracts', 'packages/storage-sqlite', 'packages/kernel', 'packages/agent-adapter', 'packages/studio', 'apps/runtime'],
    ['node_modules/vitest/vitest.mjs', 'run', '--workspace', 'vitest.workspace.ts', '--maxWorkers=1', '--no-file-parallelism',
      'tests/integration/runtime/pi-provider-compatibility.test.ts',
      'tests/integration/w3-l01/pi-agent-adapter.test.ts',
      'tests/integration/w3-l02/pi-operation-integration.test.ts',
      'tests/integration/w5-l01/pi-session-harness.test.ts',
      'tests/integration/w5-l01/pi-resource-diagnostics.test.ts',
      'tests/integration/w5-l01/pi-task-cancellation.test.ts',
      'tests/integration/runtime/chapter-audit-full.test.ts',
      'tests/integration/runtime/chapter-audit-entry-parity.test.ts']
  ];
  for (const args of commands) {
    console.log(`Running: node ${args.join(' ')}`);
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
