// Loads settings from .env (project root) or server/.env when present. Real environment variables win.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const file of [path.resolve(here, "../.env"), path.join(here, ".env")]) {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}
