import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime, RuntimeHttpServer } from '@narrative-os/runtime';
import { HttpStudioTransport } from '@narrative-os/studio';

describe('W4-L03 narrative domain proposal flow', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()?.(); });

  it('keeps Design and Plan changes as proposals until the author accepts them', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'w4-l03-domain-'));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const scope = { projectId: 'p-domain', branchId: 'main' };

    const designProposal = await transport.sendCommand<any>({
      command: 'DESIGN_PROPOSE', scope,
      changeSet: { baseRevisionId: null, added: [{ id: 'char-1', domain: 'CHARACTER', name: '林舟', naturalLanguageDesc: '设计中的主角', structuredPayload: {}, constraints: [] }], updated: [], removed: [] },
    });
    expect(await transport.sendQuery<any>({ query: 'DESIGN_CURRENT_GET', scope })).toBeNull();
    expect(await transport.sendQuery<any>({ query: 'REVIEWS_LIST', scope })).toEqual(expect.arrayContaining([expect.objectContaining({ id: designProposal.id, type: 'DESIGN_PROPOSAL' })]));
    await transport.sendCommand<any>({ command: 'REVIEW_ACCEPT', itemId: designProposal.id });
    expect((await transport.sendQuery<any>({ query: 'DESIGN_CURRENT_GET', scope })).artifacts).toHaveLength(1);

    const planProposal = await transport.sendCommand<any>({
      command: 'PLAN_PROPOSE', scope,
      changeSet: { baseRevisionId: null, addedArcs: [{ id: 'arc-1', arcType: 'CHARACTER', title: '归乡', goal: '完成返乡', entryConditions: [], exitConditions: [], entityIds: [], plotNodeIds: [], status: 'ACTIVE' }] },
    });
    expect(await transport.sendQuery<any>({ query: 'PLAN_CURRENT_GET', scope })).toBeNull();
    await transport.sendCommand<any>({ command: 'REVIEW_ACCEPT', itemId: planProposal.id });
    expect((await transport.sendQuery<any>({ query: 'PLAN_CURRENT_GET', scope })).storyArcs[0].title).toBe('归乡');
    expect(await transport.sendQuery<any>({ query: 'HARD_STATE_GET', scope })).toBeDefined();
    const context = await transport.sendQuery<any>({ query: 'CONTEXT_COMPILE', scope, profile: 'WRITER', boundaryChapterId: 'chapter-1' });
    expect(context.profile).toBe('WRITER');
    expect(context.auditTrail).toEqual(expect.objectContaining({ includedCount: expect.any(Number), withheldCount: expect.any(Number) }));
  });

  it('mounts Runtime-backed domain views instead of legacy reference panels', async () => {
    const source = await readFile(join(process.cwd(), 'apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue'), 'utf8');
    expect(source).toContain('<NarrativeDesignStudio');
    expect(source).toContain('<NarrativePlanStudio');
    expect(source).toContain('<NarrativeWritingStage');
    expect(source).not.toContain('WritingReferencePanelHost');
    expect(source).not.toContain('local-reference');
  });
});
