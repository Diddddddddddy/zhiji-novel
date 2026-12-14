import { defineWorkspace } from "vitest/config";
import { fileURLToPath } from "node:url";

const commonResolve = {
  conditions: ["node"],
  alias: {
    "@": fileURLToPath(new URL("./apps/studio/src", import.meta.url)),
    "@narrative-os/contracts/attestation": fileURLToPath(new URL("./packages/contracts/src/attestation.ts", import.meta.url)),
    "@narrative-os/contracts/browser": fileURLToPath(new URL("./packages/contracts/src/browser.ts", import.meta.url)),
    "@narrative-os/contracts/dev-testing": fileURLToPath(new URL("./packages/contracts/src/dev-testing.ts", import.meta.url)),
    "@narrative-os/contracts": fileURLToPath(new URL("./packages/contracts/src/index.ts", import.meta.url)),
    "@narrative-os/kernel": fileURLToPath(new URL("./packages/kernel/src/index.ts", import.meta.url)),
    "@narrative-os/storage-sqlite": fileURLToPath(new URL("./packages/storage-sqlite/src/index.ts", import.meta.url)),
    "@narrative-os/agent-adapter": fileURLToPath(new URL("./packages/agent-adapter/src/index.ts", import.meta.url)),
    "@narrative-os/studio/http": fileURLToPath(new URL("./packages/studio/src/http.ts", import.meta.url)),
    "@narrative-os/studio": fileURLToPath(new URL("./packages/studio/src/index.ts", import.meta.url)),
    "@narrative-os/runtime": fileURLToPath(new URL("./apps/runtime/src/index.ts", import.meta.url))
  }
};

const authorityTestSetup = fileURLToPath(new URL("./tests/setup/authority-test-key.ts", import.meta.url));
const commonTestOptions = {
  setupFiles: [authorityTestSetup],
  testTimeout: 20000
};

export default defineWorkspace([
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w1-l01",
      include: ["tests/integration/w1-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w1-l02",
      include: ["tests/integration/w1-l02/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w1-l03",
      include: ["tests/integration/w1-l03/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w1-l04",
      include: ["tests/integration/w1-l04/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w1-e2e",
      include: ["tests/integration/w1-m04-end-to-end.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "m04-audit",
      include: ["tests/integration/m04-spec-conformance-audit.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w2-l01",
      include: ["tests/integration/w2-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w2-l02",
      include: ["tests/integration/w2-l02/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w2-l03",
      include: ["tests/integration/w2-l03/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w2-l04",
      include: ["tests/integration/w2-l04/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w2-e2e",
      include: ["tests/integration/w2-e2e/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w2-audit",
      include: ["tests/integration/w2-spec-conformance-audit.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w3-l01",
      include: ["tests/integration/w3-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w3-l02",
      include: ["tests/integration/w3-l02/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w3-l03",
      include: ["tests/integration/w3-l03/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w3-l04",
      include: ["tests/integration/w3-l04/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w3-audit",
      include: ["tests/integration/w3-spec-conformance-audit.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "runtime",
      include: ["tests/integration/runtime/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      name: "w4-l01",
      include: ["tests/integration/w4-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w4-l02",
      include: ["tests/integration/w4-l02/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w4-l03",
      include: ["tests/integration/w4-l03/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w4-l04",
      include: ["tests/integration/w4-l04/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w5-l01",
      include: ["tests/integration/w5-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w5-integration",
      include: ["tests/integration/w5-*/**/*.test.ts", "apps/studio/src/stores/working-context-version.test.ts", "apps/studio/src/services/pi-workbench-client.test.ts", "!tests/integration/w5-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "golden-e2e",
      include: ["tests/integration/golden-e2e-suite.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w6-l01",
      include: ["tests/integration/w6-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w7-l01",
      include: ["tests/integration/w7-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w8-l01",
      include: ["tests/integration/w8-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w9-l01",
      include: ["tests/integration/w9-l01/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "w9-l02",
      include: ["tests/integration/w9-l02/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "dev-testing",
      include: ["tests/dev-testing/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  },
  {
    resolve: commonResolve,
    test: {
      ...commonTestOptions,
      name: "benchmarks",
      include: ["tests/benchmarks/**/*.test.ts"],
      pool: "forks",
      fileParallelism: false
    }
  }
]);
