// Cloudflare entry point. Every request goes to one container running the Express app (server/index.ts).
// The app's SQLite database lives on the container disk and Litestream streams it to R2 (see start.sh).
// Uploaded files and issued packs are stored in R2 through the "files.internal" gateway below, which only
// this container can reach: it is an outbound intercept, not a public route.
import { Container, type OutboundHandlerContext } from "@cloudflare/containers";

export { ContainerProxy } from "@cloudflare/containers";

interface Env {
  APP: DurableObjectNamespace<DisputeApp>;
  FILES: R2Bucket;
  ANTHROPIC_API_KEY?: string;
  CLAUDE_MODEL?: string;
  R2_ACCOUNT_ID: string;
  R2_BUCKET: string;
  LITESTREAM_ACCESS_KEY_ID: string;
  LITESTREAM_SECRET_ACCESS_KEY: string;
}

const FILES_HOST = "files.internal";
// Same rule as server/storage.ts: the gateway serves only the app's own keys.
const KEY = /^(files|packs)\/\d+\/[\w.\-]+$/;
// Single instance: SQLite has one writer, and the sign-in rate limit is kept in memory.
const INSTANCE = "main";

async function filesGateway(req: Request, env: Env, _ctx: OutboundHandlerContext): Promise<Response> {
  const key = decodeURIComponent(new URL(req.url).pathname.slice(1));
  if (!KEY.test(key)) return new Response("Bad key", { status: 400 });
  if (req.method === "PUT") {
    await env.FILES.put(key, req.body);
    return new Response(null, { status: 204 });
  }
  if (req.method === "DELETE") {
    await env.FILES.delete(key);
    return new Response(null, { status: 204 });
  }
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const obj = await env.FILES.get(key);
  return obj ? new Response(obj.body) : new Response("Not found", { status: 404 });
}

export class DisputeApp extends Container<Env> {
  defaultPort = 3001;
  // Idle containers stop to save cost; the next request starts one and restores the database from R2.
  sleepAfter = "20m";
  // Internet stays on so HTTPS to Claude (drafting) and R2's S3 endpoint (Litestream) stays end to end.
  // The app makes no outbound request built from user input.
  enableInternet = true;
  static outboundByHost = { [FILES_HOST]: filesGateway };

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = {
      NODE_ENV: "production",
      PORT: "3001",
      DATA_DIR: "/data",
      TRUST_PROXY: "1",
      STORAGE_URL: `http://${FILES_HOST}`,
      R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
      R2_BUCKET: env.R2_BUCKET,
      LITESTREAM_ACCESS_KEY_ID: env.LITESTREAM_ACCESS_KEY_ID,
      LITESTREAM_SECRET_ACCESS_KEY: env.LITESTREAM_SECRET_ACCESS_KEY,
      ...(env.ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } : {}),
      ...(env.CLAUDE_MODEL ? { CLAUDE_MODEL: env.CLAUDE_MODEL } : {}),
    };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // The app trusts one proxy hop for the client IP (sign-in rate limit, audit log). Replace whatever the
    // client sent so the IP cannot be spoofed.
    const headers = new Headers(request.headers);
    headers.set("X-Forwarded-For", request.headers.get("CF-Connecting-IP") ?? "");
    headers.set("X-Forwarded-Proto", "https");
    return env.APP.getByName(INSTANCE).fetch(new Request(request, { headers }));
  },
} satisfies ExportedHandler<Env>;
