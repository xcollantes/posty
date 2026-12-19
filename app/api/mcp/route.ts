import { createMcpHandler } from "@modelcontextprotocol/server";
import { buildServer } from "@/lib/mcp";
import { authenticate, tooManyFailures } from "@/lib/mcp-tokens";

/**
 * MCP endpoint (streamable HTTP, stateless) for LLM clients such as Claude
 * Code. Callers send `Authorization: Bearer <token>` with a token from
 * Settings, and act as the user who made it, in that token's workspace.
 */
async function handle(request: Request): Promise<Response> {
  const auth = await authenticate(request.headers.get("authorization"));
  if (!auth) {
    // `tailscale serve` sets this header itself, so a caller can't fake it.
    const address = request.headers.get("x-forwarded-for") ?? "unknown";
    return tooManyFailures(address)
      ? Response.json({ error: "Too many refused tokens" }, { status: 429, headers: { "Retry-After": "900" } })
      : Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return createMcpHandler(() => buildServer(auth.user, auth.scope)).fetch(request);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
