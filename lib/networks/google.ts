/**
 * Google sign-in, shared by YouTube and Google Business Profile. The consent
 * screen must be "In production": in "Testing", refresh tokens expire after 7
 * days.
 */
import { appCreds } from "@/lib/vault";
import { NETWORKS } from "./catalog";
import { fetchJson, NetworkError, secondsFromNow, url } from "./http";
import type { Account, OAuthStart, TokenSet } from "./types";

type GoogleNetwork = "youtube" | "googlebusiness";

async function token(network: GoogleNetwork, workspaceId: string, form: Record<string, string>): Promise<TokenSet> {
  const { clientId, clientSecret } = await appCreds(workspaceId, network);
  const t = await fetchJson<{ access_token: string; expires_in?: number; refresh_token?: string }>(
    "https://oauth2.googleapis.com/token",
    { method: "POST", form: { ...form, client_id: clientId, client_secret: clientSecret } },
  ).catch((err) => {
    if (err instanceof NetworkError && err.message.includes("invalid_grant")) {
      throw new NetworkError(`Google revoked the ${NETWORKS[network].label} login; reconnect the account`, err.status, false, true);
    }
    throw err;
  });
  // Google usually doesn't send a new refresh token: undefined keeps the old one.
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: secondsFromNow(t.expires_in) };
}

export async function googleAuthorize(network: GoogleNetwork, scope: string, ctx: OAuthStart): Promise<{ url: string }> {
  return {
    url: url("https://accounts.google.com/o/oauth2/v2/auth", {
      client_id: (await appCreds(ctx.workspaceId, network)).clientId,
      redirect_uri: ctx.redirectUri,
      response_type: "code",
      scope,
      access_type: "offline",
      prompt: "select_account consent", // chooser, so a 2nd Google account can be added
      include_granted_scopes: "true",
      state: ctx.state,
    }),
  };
}

export const googleExchange = (network: GoogleNetwork, ctx: OAuthStart & { code: string }) =>
  token(network, ctx.workspaceId, { code: ctx.code, redirect_uri: ctx.redirectUri, grant_type: "authorization_code" });

export const googleRefresh = (network: GoogleNetwork, acct: Account) =>
  token(network, acct.workspaceId, { grant_type: "refresh_token", refresh_token: acct.refreshToken ?? "" });
