import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(process.cwd(), 'apps', 'studio', 'src');
const visit = async (dir: string): Promise<string[]> => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(async entry => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? visit(path) : [path];
}))).flat();

describe('W4-L04 production Studio architecture boundary', () => {
  it('has neither renderer Provider bypasses nor SQLite imports', async () => {
    const files = (await visit(root)).filter(path => /\.(ts|vue)$/.test(path));
    const violations = (await Promise.all(
      files.map(async file => {
        const source = await readFile(file, 'utf8');
        if (source.includes('@narrative-os/storage-sqlite') || source.includes("from 'node:sqlite'") || source.includes("from \"node:sqlite\"")) return file;
        if (source.includes('chat/completions') || source.includes('images/generations') || source.includes('local-ai-client')) return file;
        return null;
      })
    )).filter((f): f is string => f !== null);
    expect(violations).toEqual([]);
  }, 30000);
});
