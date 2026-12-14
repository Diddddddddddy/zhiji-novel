import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const mappings = [
  ["ENGINEERING_BASELINE_v0.2_FROZEN_2026-09-10.md", "docs/specs/global"],
  ["SPEC-W4-L01_Owned_Narrative_Studio_Single_Client_Boundary_v0.1_FROZEN_2026-09-10.md", "docs/specs/leaves/wave4"],
  ["SPEC-W4-L02_Unified_Model_Config_Pi_Only_Narrative_AI_v0.1_FROZEN_2026-09-10.md", "docs/specs/leaves/wave4"],
  ["SPEC-W4-L03_Narrative_Domain_UX_Convergence_Legacy_Migration_v0.1_FROZEN_2026-09-10.md", "docs/specs/leaves/wave4"],
  ["SPEC-W4-L04_Offline_Reconciliation_Runtime_Security_Product_E2E_v0.1_FROZEN_2026-09-10.md", "docs/specs/leaves/wave4"],
  ["WAVE4_PRODUCT_CONVERGENCE_DESIGN_v0.1_APPROVED_2026-09-10.md", "docs/specs"],
  ["WAVE4_FROZEN_README_2026-09-10.md", "docs/specs"]
];

const mismatches = [];
for (const [name, authorityDirectory] of mappings) {
  const mirrorPath = resolve(root, "specs/wave04", name);
  const authorityPath = resolve(root, authorityDirectory, name);
  const [mirror, authority] = await Promise.all([
    readFile(mirrorPath),
    readFile(authorityPath)
  ]);
  if (!mirror.equals(authority)) mismatches.push(name);
}

if (mismatches.length > 0) {
  console.error(`Wave 04 spec mirror differs from docs/specs authority: ${mismatches.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`Wave 04 spec mirror verified: ${mappings.length} files are byte-identical.`);
}
