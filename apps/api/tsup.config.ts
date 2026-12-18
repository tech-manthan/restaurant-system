import { defineConfig } from "tsup";
export default defineConfig({
  entry: ["src/server.ts", "src/migrate-cli.ts", "src/seed.ts", "src/licence-cli.ts"],
  format: ["esm"],
  platform: "node",
  target: "node20",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  // bundle the workspace package; keep real npm deps external
  noExternal: ["@parosa/shared"],
});
