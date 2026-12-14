import { preflight } from "./ui-acceptance-guard.mjs";
export default async function globalSetup() { await preflight(); }
