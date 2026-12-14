import { postcheck } from "./ui-acceptance-guard.mjs";
export default async function globalTeardown() { await postcheck(); }
