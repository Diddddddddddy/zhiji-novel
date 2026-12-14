import { isAbsolute, relative, resolve } from "node:path";
import { toPosix } from "../util.js";

export interface PlaywrightAttachment {
  readonly name?: string;
  readonly contentType?: string;
  readonly path?: string;
  readonly body?: string;
}

export interface PlaywrightResult {
  readonly status?: string;
  readonly duration?: number;
  readonly error?: { readonly message?: string; readonly stack?: string };
  readonly errors?: readonly { readonly message?: string }[];
  readonly stdout?: readonly { readonly text?: string }[];
  readonly stderr?: readonly { readonly text?: string }[];
  readonly attachments?: readonly PlaywrightAttachment[];
  readonly retry?: number;
}

export interface PlaywrightTest {
  readonly title?: string;
  readonly projectName?: string;
  readonly status?: string;
  readonly expectedStatus?: string;
  readonly results?: readonly PlaywrightResult[];
}

export interface PlaywrightSpec {
  readonly title?: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly ok?: boolean;
  readonly tests?: readonly PlaywrightTest[];
}

export interface PlaywrightSuite {
  readonly title?: string;
  readonly file?: string;
  readonly specs?: readonly PlaywrightSpec[];
  readonly suites?: readonly PlaywrightSuite[];
}

export interface PlaywrightReport {
  readonly suites?: readonly PlaywrightSuite[];
  readonly errors?: readonly { readonly message?: string }[];
}

export interface PlaywrightObservation {
  readonly file: string;
  readonly name: string;
  readonly status: "PASS" | "FAIL" | "PARTIAL" | "NOT_TESTED" | "INCONCLUSIVE";
  readonly durationMs: number | null;
  readonly failureMessages: readonly string[];
  readonly attachments: readonly { readonly name: string; readonly path: string | null; readonly contentType: string | null }[];
}

export function readPlaywrightObservations(report: PlaywrightReport, repoRoot: string, outputDir: string | null): PlaywrightObservation[] {
  const observations: PlaywrightObservation[] = [];
  const visit = (suite: PlaywrightSuite, titles: string[]): void => {
    const nextTitles = suite.title && !/\.spec\.ts$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      const file = spec.file ? normalizeFile(repoRoot, spec.file, "tests/browser") : "";
      const specTitle = [...nextTitles, spec.title ?? ""].filter(Boolean).join(" > ");
      const tests = spec.tests ?? [];
      if (tests.length === 0) {
        observations.push({
          file,
          name: specTitle,
          status: spec.ok ? "PASS" : "FAIL",
          durationMs: null,
          failureMessages: [],
          attachments: []
        });
      }
      for (const test of tests) {
        const name = test.title && test.title !== spec.title ? `${specTitle} > ${test.title}` : specTitle;
        const results = test.results ?? [];
        const last = results[results.length - 1];
        const status = mapStatus(test.status, test.expectedStatus);
        const failureMessages = [last?.error?.message, ...(last?.errors ?? []).map((item) => item.message)]
          .filter((value): value is string => Boolean(value));
        const attachments: { name: string; path: string | null; contentType: string | null }[] = [];
        for (const attachment of last?.attachments ?? []) {
          const attachmentPath = attachment.path
            ? (isAbsolute(attachment.path) ? attachment.path : resolve(outputDir ?? repoRoot, attachment.path))
            : null;
          attachments.push({ name: attachment.name ?? "attachment", path: attachmentPath, contentType: attachment.contentType ?? null });
        }
        observations.push({
          file,
          name,
          status,
          durationMs: typeof last?.duration === "number" ? last.duration : null,
          failureMessages,
          attachments
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, nextTitles);
  };
  for (const suite of report.suites ?? []) visit(suite, []);
  return observations;
}

function mapStatus(status: string | undefined, expectedStatus: string | undefined): PlaywrightObservation["status"] {
  if (status === "expected") return "PASS";
  if (status === "unexpected") return "FAIL";
  if (status === "flaky") return "PARTIAL";
  if (status === "skipped") return "NOT_TESTED";
  if (expectedStatus === "skipped") return "NOT_TESTED";
  return "INCONCLUSIVE";
}

function normalizeFile(repoRoot: string, file: string, testDir: string): string {
  const normalizedRoot = toPosix(repoRoot);
  const normalizedFile = toPosix(file);
  if (normalizedFile.startsWith(normalizedRoot + "/")) return normalizedFile.slice(normalizedRoot.length + 1);
  if (isAbsolute(file)) return toPosix(relative(repoRoot, file));
  if (normalizedFile.startsWith("tests/")) return normalizedFile;
  return toPosix(resolve(repoRoot, testDir, normalizedFile)).slice(normalizedRoot.length + 1);
}
