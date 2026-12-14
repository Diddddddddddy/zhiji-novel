import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRuntime } from '../apps/runtime/dist/index.js';
import { computeWorkingTextHash } from '../packages/contracts/dist/index.js';

// Controlled probe: no model calls, real book access or persistent key material.
const output = process.argv[2];
if (!output) throw new Error('Provide a fresh evidence JSON path');
const directory = mkdtempSync(join(tmpdir(), 'narrative-knowledge-lifecycle-'));
const originalKey = process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
const originalEnvironment = process.env.NODE_ENV;
const originalTestRoot = process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY;
const pair = generateKeyPairSync('ed25519');
process.env.NODE_ENV = 'test';
process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const runtime = await createRuntime({ dataDir: directory });
try {
  const scope = { projectId: 'knowledge-lifecycle-probe', branchId: 'main' };
  const actor = { kind: 'user', id: 'isolated-author' };
  const entity = runtime.kernel.createEntity({ ...scope, type: 'Character', displayName: '江渡', actor, operationId: 'entity' });
  const text = '江渡原先不知道自己身处何处。江渡读信后确认自己位于北岸。';
  const hash = computeWorkingTextHash(text);
  const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: 'MANUSCRIPT', focusedObjectType: 'CHAPTER', focusedObjectId: 'chapter-1',
    baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null }, structuredState: { content: text } });
  const span = { sourceKind: 'WORKING_CONTEXT', sourceId: snapshot.snapshotId, contentHash: hash, quoteHash: hash, startOffset: 0, endOffset: text.length, quotedText: text };
  const interpretation = { schemaVersion: 'semantic-ir-v1', recipeVersion: 'isolated-lifecycle-fixture', coverage: 'PARTIAL', entities: [], claims: [], events: [],
    propositions: [{ propositionId: 'model-local-proposition-1', subject: { kind: 'ENTITY', entityId: entity.id }, predicateId: 'location.at', object: { kind: 'VALUE', value: '北岸' }, canonicalText: '江渡位于北岸' }],
    knowledgeChanges: [{ candidateId: 'knowledge-1', characterEntityId: entity.id, propositionId: 'model-local-proposition-1', fromState: 'UNKNOWN', toState: 'KNOWS', channel: 'READ', boundary: { kind: 'CHAPTER', chapterId: 'chapter-1' }, sourceSpans: [span] }] };
  const report = runtime.kernel.semantic.auditChapter({ ...scope, chapterId: 'chapter-1', mode: 'FULL', draftSnapshotId: snapshot.snapshotId,
    draftContentHash: snapshot.contentHash, draftTextHash: hash, draftWorkingVersion: snapshot.workingVersion, baseRevisions: snapshot.baseRevisions, includeSoftDiagnostics: true }, text, interpretation);
  runtime.kernel.createWorkingDraft({ ...scope, chapterId: 'chapter-1', title: '知识链路探针', content: text, authoringState: 'COMPLETED', origin: 'user', actor, operationId: 'draft' });
  const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId: 'chapter-1', actor, operationId: 'submit' });
  runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: 'accept' });
  const proposal = await runtime.kernel.compileFormal({ sourceRevisionId: source.id, actor, operationId: 'compile', semanticAnalysisRunId: report.auditId,
    semanticInterpretationVersion: 'semantic-ir-v1:isolated-lifecycle-fixture' });
  const bundle = runtime.kernel.getCandidateBundle('bundle-compile');
  let revision, activationError;
  try { revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: 'activate' }); }
  catch (error) { activationError = error.message; }
  const result = { fixture: true, realModel: false, scope, sourceText: text, interpretation,
    knowledgeInAudit: report.interpretation.knowledgeChanges.length, knowledgeInBundle: bundle.knowledgeCandidates,
    proposalHardCandidates: proposal.hardCanonCandidates, eligible: proposal.isEligibleForCommit,
    ...(activationError ? { activationError } : {}),
    canonEvents: revision ? runtime.kernel.listCanonEvents(revision.id) : [],
    projectedKnowledge: runtime.kernel.listCharacterKnowledge(scope, entity.id),
    warning: 'Observed lifecycle behavior, not a semantic quality metric or approved contract.' };
  mkdirSync(resolve(output, '..'), { recursive: true });
  writeFileSync(resolve(output), JSON.stringify(result, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ audit: result.knowledgeInAudit, bundle: result.knowledgeInBundle.length,
    canonEvents: result.canonEvents.length, characterKnowledge: result.projectedKnowledge.length, activationError }));
} finally {
  await runtime.close();
  if (originalKey === undefined) delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
  else process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = originalKey;
  if (originalEnvironment === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment;
  if (originalTestRoot === undefined) delete process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY;
  else process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY = originalTestRoot;
  rmSync(directory, { recursive: true, force: true });
}
