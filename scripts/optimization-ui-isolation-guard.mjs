import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve, relative, isAbsolute, join } from 'node:path';

export default async function setup() {
  const directory = resolve(process.env.NARRATIVE_ACCEPTANCE_DATA_DIR ?? '');
  const boundary = resolve('test-results/acceptance-evidence');
  const child = relative(boundary, directory);
  if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('OPTIMIZATION_UI_REQUIRES_ISOLATED_FIXTURE');
  const fixture = JSON.parse(readFileSync(join(directory, 'optimization-fixture.json'), 'utf8'));
  const projectIds = () => {
    const db = new DatabaseSync(join(directory, 'narrative.db'), { readOnly: true });
    try { return db.prepare('SELECT project_id FROM narrative_projects ORDER BY project_id').all().map(row => row.project_id); }
    finally { db.close(); }
  };
  const before = projectIds();
  if (before.length !== 1 || before[0] !== fixture.projectId) throw new Error('OPTIMIZATION_UI_UNEXPECTED_PROJECTS');
  const runDir = resolve(process.env.NARRATIVE_ACCEPTANCE_RUN_DIR ?? join(directory, 'browser-run'));
  const runChild = relative(directory, runDir);
  if (!runChild || runChild.startsWith('..') || isAbsolute(runChild)) throw new Error('OPTIMIZATION_UI_OUTPUT_OUTSIDE_FIXTURE');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'isolation-before.json'), JSON.stringify({ directory, fixture, projectIds: before }, null, 2));
  return async () => {
    const after = projectIds();
    writeFileSync(join(runDir, 'isolation-after.json'), JSON.stringify({ projectIds: after }, null, 2));
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('OPTIMIZATION_UI_PROJECT_SET_CHANGED');
  };
}
