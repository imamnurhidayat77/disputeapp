import { HttpError } from "./errors.ts";
import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { db, all, run, tx } from "./db.ts";
import { resumeOcr } from "./ocr.ts";
import { applyForwards, cleanForwardParties } from "./forward.ts";
import { aiEnabled, MODEL } from "./ai.ts";
import { sizeOnDisk } from "./storage.ts";
import { bodyIsSane } from "./validate.ts";
import { routes as accounts } from "./routes/accounts.ts";
import { routes as cases } from "./routes/cases.ts";
import { routes as documents } from "./routes/documents.ts";
import { routes as assist } from "./routes/assist.ts";
import { routes as evidence } from "./routes/evidence.ts";
import { routes as notes } from "./routes/notes.ts";
import { routes as trash } from "./routes/trash.ts";
import { routes as financial } from "./routes/financial.ts";
import { routes as claims } from "./routes/claims.ts";
import { routes as packs } from "./routes/packs.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "5mb" }));
app.use((req, _res, next) => {
  req.body ??= {};
  if (!bodyIsSane(req.body)) return next(new HttpError(400, "The request is too large or too deeply nested."));
  next();
});

/* ------------------------------------------------------------------ security headers, same-origin writes */
app.disable("x-powered-by");
// A number is how many proxies to trust: as text, Express would read "1" as an address and log the proxy instead of the visitor.
if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (req.secure || process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
  // Cookie auth: refuse state-changing requests that a browser sent from another site.
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.header("origin");
    let host = "";
    try { host = origin ? new URL(origin).host : ""; } catch { /* "null" or malformed origin */ }
    if (origin && host !== req.header("host")) return res.status(403).json({ error: "Cross-site request refused." });
    // Browsers that omit Origin still send Sec-Fetch-Site.
    if (!origin && req.header("sec-fetch-site") === "cross-site") return res.status(403).json({ error: "Cross-site request refused." });
  }
  next();
});

/* ------------------------------------------------------------------ routes: accounts first, because it holds the sign-in check for all that follow */
for (const routes of [accounts, cases, documents, assist, evidence, notes, trash, financial, claims, packs]) app.use(routes);

/* ------------------------------------------------------------------ errors and static client */

app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err instanceof HttpError ? err.status
    : err instanceof multer.MulterError ? (err.code === "LIMIT_FILE_SIZE" ? 413 : 400)
    : /constraint failed/i.test(String(err.message)) && /sqlite/i.test(String(err.code)) ? 400
    // A list or object where one value belongs: SQLite refuses to store it.
    : /cannot be bound to SQLite|Unknown named parameter/i.test(String(err.message)) ? 400
    : err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  // Internal errors (SQL, file system...) are logged, never sent to the browser.
  if (status === 400 && /constraint failed|cannot be bound|Unknown named parameter/i.test(String(err.message)) && !(err instanceof HttpError)) return res.status(400).json({ error: "One of the values is not allowed. Check the form and try again." });
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "A file is larger than 50 MB. Split it or save a smaller copy, then try again." });
  const known = err instanceof HttpError || err instanceof multer.MulterError || (status < 500 && err.expose);
  res.status(status).json({ error: known ? err.message : "Something went wrong on the server. Try again, and tell an administrator if it keeps happening.", code: err instanceof HttpError ? err.code : undefined });
});

const dist = path.resolve(here, "../dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get("/{*any}", (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

export { app };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // Log and keep serving on a stray promise rejection; crash (and let the supervisor restart) on anything worse.
  process.on("unhandledRejection", (e) => console.error("unhandled rejection", e));
  try { tx(resumeOcr); } catch (e) { console.error("queueing OCR failed", e); }
  try { tx(applyForwards); tx(cleanForwardParties); } catch (e) { console.error("reading forwarded emails failed", e); }
  // Files imported before sizes were kept: fill in the size of each one found on this machine.
  try { tx(() => { for (const r of all("SELECT id, file_path FROM documents WHERE size IS NULL AND file_path IS NOT NULL")) { const n = sizeOnDisk(r.file_path); if (n !== null) run("UPDATE documents SET size=? WHERE id=?", n, r.id); } }); } catch (e) { console.error("reading file sizes failed", e); }
  const port = Number(process.env.PORT || 3001);
  app.listen(port, () => console.log(`Dispute platform API on http://localhost:${port} (AI: ${aiEnabled() ? MODEL : "offline template"})`));
}
void db;
