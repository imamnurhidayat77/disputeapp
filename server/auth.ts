// Accounts and sessions: scrypt password hashes, opaque session tokens in an httpOnly cookie (only a SHA-256 of the token is stored).
import crypto from "node:crypto";
import type express from "express";
import { db, all, get, run } from "./db.ts";

// Schema additions (idempotent for databases created before accounts existed).
const cols = all("PRAGMA table_info(users)").map((c) => c.name);
if (!cols.includes("password_hash")) db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT");
if (!cols.includes("is_admin")) db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
if (!cols.includes("disabled")) db.exec("ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
if (!cols.includes("last_login_at")) db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT");
db.exec(`CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL
)`);

export const COOKIE = "dp_session";
const SESSION_DAYS = 14;
export const PUBLIC_USER = "id, name, email, is_admin, disabled, last_login_at";

// scrypt cost per OWASP Password Storage guidance (N=2^17, r=8, p=1). The cost is stored with each hash,
// so it can be raised later; older hashes ("scrypt$salt$hash", N=2^14) still verify and are upgraded at sign-in.
const N = 2 ** 17, R = 8, P = 1, MAXMEM = 256 * 1024 * 1024;
export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt2$${N}$${salt.toString("base64")}$${h.toString("base64")}`;
}
export function verifyPassword(pw: string, stored: string | null | undefined) {
  if (!stored) return false;
  const parts = stored.split("$");
  let n = 2 ** 14, salt: string, hash: string;
  if (parts[0] === "scrypt2" && parts.length === 4) { n = Number(parts[1]); [, , salt, hash] = parts; }
  else if (parts[0] === "scrypt" && parts.length === 3) [, salt, hash] = parts;
  else return false;
  if (!salt || !hash || !Number.isInteger(n) || n < 2 ** 14 || n > 2 ** 20) return false;
  const want = Buffer.from(hash, "base64");
  const got = crypto.scryptSync(pw, Buffer.from(salt, "base64"), want.length, { N: n, r: R, p: P, maxmem: MAXMEM });
  return crypto.timingSafeEqual(want, got);
}
export const needsRehash = (stored: string | null | undefined) => !!stored && !stored.startsWith(`scrypt2$${N}$`);
/** Compared against when the email is unknown, so sign-in time does not reveal which emails exist. */
export const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString("hex"));
/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(pw: unknown) {
  if (typeof pw !== "string" || pw.length < 10) return "Use at least 10 characters for the password.";
  if (pw.length > 200) return "That password is too long.";
  return null;
}

const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
export function createSession(userId: number) {
  const token = crypto.randomBytes(32).toString("base64url");
  run("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?, datetime('now', ?))", sha(token), userId, `+${SESSION_DAYS} days`);
  run("UPDATE users SET last_login_at=datetime('now') WHERE id=?", userId);
  return token;
}
export function endSession(token: string | undefined) {
  if (token) run("DELETE FROM sessions WHERE token_hash=?", sha(token));
}
export function endAllSessions(userId: number) {
  run("DELETE FROM sessions WHERE user_id=?", userId);
}
export function userForToken(token: string | undefined) {
  if (!token) return undefined;
  return get(`SELECT ${PUBLIC_USER.split(", ").map((c) => "u." + c).join(", ")} FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at > datetime('now') AND u.disabled=0`, sha(token));
}
run("DELETE FROM sessions WHERE expires_at <= datetime('now')");

export function readCookie(req: express.Request, name: string) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();   // our tokens are plain base64url
  }
  return undefined;
}
export function setSessionCookie(req: express.Request, res: express.Response, token: string | null) {
  const secure = req.secure || process.env.NODE_ENV === "production";
  const parts = [`${COOKIE}=${token ?? ""}`, "Path=/", "HttpOnly", "SameSite=Lax", token ? `Max-Age=${SESSION_DAYS * 86400}` : "Max-Age=0"];
  if (secure) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

/** Simple fixed-window limiter for sign-in attempts: per address and email, and (with a higher limit) per address over all emails. */
const attempts = new Map<string, { n: number; until: number }>();
export function tooManyAttempts(key: string, max = 8) {
  const a = attempts.get(key);
  return !!a && a.until > Date.now() && a.n >= max;
}
export function noteFailedAttempt(key: string) {
  if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k);
  const a = attempts.get(key);
  if (!a || a.until < Date.now()) attempts.set(key, { n: 1, until: Date.now() + 15 * 60_000 });
  else a.n++;
}
export const clearAttempts = (key: string) => attempts.delete(key);

export const setupNeeded = () => !get("SELECT 1 FROM users WHERE password_hash IS NOT NULL AND disabled=0 AND is_admin=1");
export const normEmail = (e: unknown) => (typeof e === "string" ? e.trim().toLowerCase() : "");
export const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;
