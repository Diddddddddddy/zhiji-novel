import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NarrativeKernel } from '@narrative-os/kernel';
import { SqliteNarrativeStore } from '@narrative-os/storage-sqlite';
import { MockModelProvider, PiAgentAdapter } from '@narrative-os/agent-adapter';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const studioSource = join(process.cwd(), 'apps', 'studio', 'src');

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  }));
  return nested.flat();
}

describe('W4-L02 Studio narrative AI boundary', () => {
  it('routes narrative text UI through the Runtime facade, not the legacy provider helper', async () => {
    const files = (await filesUnder(studioSource)).filter(path => /\.(ts|vue)$/.test(path));
    const offenders = (await Promise.all(
      files.map(async path => {
        if (path.endsWith('local-ai-client.ts') || path.endsWith('local-ai-images.ts')) return null;
        const source = await readFile(path, 'utf8');
        return source.includes("@/utils/local-ai-client") ? path : null;
      })
    )).filter((p): p is string => p !== null);
    expect(offenders).toEqual([]);
  }, 30000);

  it('does not retain the legacy browser model-store key', async () => {
    const source = await readFile(join(studioSource, 'storage', 'local-ai-models.ts'), 'utf8');
    expect(source).not.toContain('localStorage');
    expect(source).not.toContain('indexedDB');
    expect(source).not.toContain('apiKey: string');
  });

  it('uses explicit Agent roles: only Writer requests may return insertable text candidates', async () => {
    const [facade, client] = await Promise.all([
      readFile(join(studioSource, 'utils', 'runtime-ai-client.ts'), 'utf8'),
      readFile(join(studioSource, 'services', 'narrative-os-client.ts'), 'utf8'),
    ]);

    expect(facade).not.toContain('roleForScene');
    expect(client).toContain("role: 'WRITER'");
    expect(client).toContain("requestArchitectSuggestion(scope: ProjectBranch, task: string, modelProfileId?: string)");
    expect(client).toContain("this.runAgentOperation(scope, '', task, 'ARCHITECT', modelProfileId, true)");
    expect(client).toContain("this.runAgentOperation(scope, '', task, 'PLANNER', modelProfileId, true)");
  });

  it('returns Writer assistance as a candidate without draft mutation tools', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w4-l02-candidate-'));
    const kernel = new NarrativeKernel(new SqliteNarrativeStore(join(dir, 'narrative.db')));
    const provider = new MockModelProvider();
    provider.enqueueResponse({ message: { role: 'assistant', content: '安全的候选续写。' } });
    try {
      const result = await new PiAgentAdapter(kernel, provider).runRoleAgent({
        role: 'WRITER', task: '续写这一段', projectId: 'p', branchId: 'main', boundaryChapterId: 'ch-1',
        revisions: { projectId: 'p', branchId: 'main', canonRevisionId: null, designRevisionId: null, planRevisionId: null },
        candidateOnly: true,
      });
      expect(result.output).toEqual({ kind: 'TEXT_CANDIDATE', text: '安全的候选续写。' });
      expect(provider.callHistory[0]?.tools).toEqual([]);
      expect(kernel.getWorkingDraft({ projectId: 'p', branchId: 'main', chapterId: 'ch-1' })).toBeNull();
    } finally {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
