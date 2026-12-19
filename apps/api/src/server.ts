import { buildApp } from "./app";
import { createContext, startLicence } from "./bootstrap";
import { migrate } from "./migrate";

const ctx = await createContext();
if (process.env.AUTO_MIGRATE !== "false") {
  const applied = await migrate(ctx.db);
  if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
}
await startLicence(ctx);
const app = await buildApp(ctx, { logger: true });
if (ctx.cfg.DEPLOY_MODE === "selfhost" && !ctx.licence.valid) {
  app.log.warn(`Self-host licence: ${ctx.licence.reason}. Running core modules only (QR ordering, POS, kitchen display).`);
}
await app.listen({ port: ctx.cfg.PORT, host: ctx.cfg.HOST });

const shutdown = async () => {
  await app.close();
  await ctx.bus.stop();
  await ctx.db.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
