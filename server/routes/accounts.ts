// Sign-in, sign-out, passwords and user administration. Everything after the sign-in check needs a signed-in user.
import { HttpError, fail } from "../errors.ts";
import express from "express";
import { all, get, run, tx, audit } from "../db.ts";
import { COOKIE, PUBLIC_USER, readCookie, setSessionCookie, userForToken, createSession, endSession, endAllSessions, hashPassword, verifyPassword, passwordProblem, DUMMY_HASH, needsRehash, tooManyAttempts, noteFailedAttempt, clearAttempts, setupNeeded, normEmail, validEmail } from "../auth.ts";
import { type Req, clientIp, needAdmin } from "../http.ts";

export const routes = express.Router();

routes.get("/api/auth/state", (req: Req, res) => {
  res.json({ setupNeeded: setupNeeded(), user: userForToken(readCookie(req, COOKIE)) ?? null });
});
routes.post("/api/auth/setup", (req: Req, res) => {
  if (!setupNeeded()) fail(409, "This workspace already has an administrator. Sign in instead.");
  const name = String(req.body.name || "").trim(), email = normEmail(req.body.email), pw = req.body.password;
  if (!name) fail(400, "Enter your name.");
  if (!validEmail(email)) fail(400, "Enter a valid email address.");
  const bad = passwordProblem(pw); if (bad) fail(400, bad);
  const id = tx(() => {
    const existing = get("SELECT id FROM users WHERE email=?", email);
    const uid = existing
      ? (run("UPDATE users SET name=?, password_hash=?, is_admin=1, disabled=0 WHERE id=?", name, hashPassword(pw), existing.id), existing.id)
      : run("INSERT INTO users (name, email, password_hash, is_admin) VALUES (?,?,?,1)", name, email, hashPassword(pw)).id;
    // The first administrator takes ownership of any case created before accounts existed.
    run("INSERT OR IGNORE INTO case_members (case_id, user_id, role) SELECT id, ?, 'owner' FROM cases", uid);
    return uid;
  });
  audit(null, id, "account.setup");
  setSessionCookie(req, res, createSession(id));
  res.json({ ok: true });
});
routes.post("/api/auth/login", (req: Req, res) => {
  const email = normEmail(req.body.email), ip = clientIp(req), key = `${ip}|${email}`;
  // Per email from one address, and per address over many emails. Never per email alone: that would let anyone lock someone out.
  if (tooManyAttempts(key) || tooManyAttempts(ip, 40)) fail(429, "Too many attempts. Wait 15 minutes and try again.");
  const u = get("SELECT * FROM users WHERE email=?", email);
  // Always run the hash check so an unknown email takes as long as a wrong password.
  const ok = verifyPassword(String(req.body.password || ""), u?.password_hash ?? DUMMY_HASH);
  if (!u || u.disabled || !ok) {
    noteFailedAttempt(key); noteFailedAttempt(ip);
    audit(null, u?.id ?? null, "account.login_failed", { email: email.slice(0, 254), ip: clientIp(req) });
    fail(401, "Email or password is incorrect.");
  }
  clearAttempts(key);
  if (needsRehash(u.password_hash)) run("UPDATE users SET password_hash=? WHERE id=?", hashPassword(String(req.body.password)), u.id);
  audit(null, u.id, "account.login", { ip: clientIp(req) });
  setSessionCookie(req, res, createSession(u.id));
  res.json({ ok: true });
});
routes.post("/api/auth/logout", (req: Req, res) => {
  endSession(readCookie(req, COOKIE));
  setSessionCookie(req, res, null);
  res.json({ ok: true });
});

// Everything below needs a signed-in user.
routes.use("/api", (req: Req, _res, next) => {
  req.user = userForToken(readCookie(req, COOKIE));
  if (!req.user) return next(new HttpError(401, "Your session has ended. Sign in again."));
  next();
});

routes.post("/api/auth/password", (req: Req, res) => {
  const u = get("SELECT password_hash FROM users WHERE id=?", req.user.id);
  if (!verifyPassword(String(req.body.current || ""), u.password_hash)) fail(400, "Your current password is incorrect.");
  const bad = passwordProblem(req.body.password); if (bad) fail(400, bad);
  run("UPDATE users SET password_hash=? WHERE id=?", hashPassword(req.body.password), req.user.id);
  endAllSessions(req.user.id);
  setSessionCookie(req, res, createSession(req.user.id));
  audit(null, req.user.id, "account.password");
  res.json({ ok: true });
});

routes.get("/api/users", (req: Req, res) => {
  // Non-admins only need names and emails to add people to a case.
  res.json(req.user.is_admin ? all(`SELECT ${PUBLIC_USER}, password_hash IS NOT NULL AS can_sign_in FROM users ORDER BY name`)
    : all("SELECT id, name, email FROM users WHERE disabled=0 ORDER BY name"));
});
routes.post("/api/users", (req: Req, res) => {
  needAdmin(req);
  const name = String(req.body.name || "").trim(), email = normEmail(req.body.email);
  if (!name) fail(400, "Enter a name.");
  if (!validEmail(email)) fail(400, "Enter a valid email address.");
  if (get("SELECT 1 FROM users WHERE email=?", email)) fail(409, "A user with that email already exists.");
  const bad = passwordProblem(req.body.password); if (bad) fail(400, bad);
  const r = run("INSERT INTO users (name, email, password_hash, is_admin) VALUES (?,?,?,?)", name, email, hashPassword(req.body.password), req.body.is_admin ? 1 : 0);
  audit(null, req.user.id, "user.create", { user_id: r.id, email });
  res.json({ id: r.id });
});
routes.patch("/api/users/:id", (req: Req, res) => {
  needAdmin(req);
  const id = Number(req.params.id), b = req.body;
  const u = get("SELECT * FROM users WHERE id=?", id) || fail(404, "User not found.");
  if (id === req.user.id && (b.disabled || b.is_admin === false)) fail(400, "You cannot remove your own administrator access.");
  tx(() => {
    if (typeof b.name === "string" && b.name.trim()) run("UPDATE users SET name=? WHERE id=?", b.name.trim(), id);
    if (b.is_admin !== undefined) run("UPDATE users SET is_admin=? WHERE id=?", b.is_admin ? 1 : 0, id);
    if (b.disabled !== undefined) { run("UPDATE users SET disabled=? WHERE id=?", b.disabled ? 1 : 0, id); if (b.disabled) endAllSessions(id); }
    if (b.password !== undefined) {
      const bad = passwordProblem(b.password); if (bad) fail(400, bad);
      run("UPDATE users SET password_hash=? WHERE id=?", hashPassword(b.password), id);
      endAllSessions(id);
    }
  });
  audit(null, req.user.id, "user.update", { user_id: id, email: u.email, fields: Object.keys(b).filter((k) => k !== "password").concat(b.password ? ["password reset"] : []) });
  res.json({ ok: true });
});
