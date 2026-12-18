import { loadConfig } from "./config";
import { createPool } from "./db";
import { migrate } from "./migrate";

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
migrate(db)
  .then((applied) => {
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date");
    return db.end();
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
