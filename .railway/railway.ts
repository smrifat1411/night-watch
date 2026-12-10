import { defineRailway, project, service } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "night-watch";
export default defineRailway(() => {
  const nightWatch = service("night-watch", {
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    start: "node dist/main.js",
    healthcheck: "/health",
    replicas: { "asia-southeast1-eqsg3a": 1 },
  });

  return project("night-watch", {
    variables: { managed: false },
    resources: [nightWatch],
  });
});
