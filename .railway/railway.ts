import { defineRailway, project, service, volume } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "night-watch";
export default defineRailway(() => {
  // Holds the per-night journal (JOURNAL_DIR=/data). A volume also rules out replicas and overlapping deploys,
  // which keeps every night in one process.
  const journal = volume("night-watch-journal", { region: "asia-southeast1-eqsg3a", sizeMB: 500 });

  const nightWatch = service("night-watch", {
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    start: "node dist/main.js",
    healthcheck: "/health",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { restartPolicyType: "ALWAYS", sleepApplication: false },
    volumeMounts: { "/data": journal },
  });

  return project("night-watch", {
    variables: { managed: false },
    resources: [nightWatch, journal],
  });
});
