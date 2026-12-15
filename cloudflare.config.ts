import type { CloudflareConfig } from "cf/config";

export default {
  worker: {
    name: "case",
    compatibilityDate: "2026-12-15",
    entrypoint: "./src/index.ts",
    env: {
      DB: {
        type: "d1",
        name: "police-cases-db",
      },
    },
    triggers: [
      {
        type: "scheduled",
        schedule: "*/15 * * * *",
      },
    ],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
  },
} satisfies CloudflareConfig;
