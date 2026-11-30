import { startServer } from "../lib/gateway/server-factory.mjs";

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

try {
  await startServer({ env: process.env });
} catch (error) {
  console.error(`[leo-shrimp] fatal: ${error?.stack || error?.message || error}`);
  process.exit(1);
}
