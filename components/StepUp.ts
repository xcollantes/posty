"use client";

import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { stepUp, stepUpOptions } from "@/app/actions/library";

/** The JSON helpers shipped in Chrome 129, Firefox 119 and Safari 18.4. */
export function assertPasskeys() {
  if (typeof PublicKeyCredential === "undefined" || !("parseCreationOptionsFromJSON" in PublicKeyCredential)) {
    throw new Error("This browser doesn't support passkeys. Update it or try another one.");
  }
}

/** A readable message for a failed navigator.credentials call. */
export function passkeyError(e: unknown): string {
  if (e instanceof DOMException && e.name === "NotAllowedError") return "Cancelled, or the passkey prompt timed out.";
  if (e instanceof DOMException && e.name === "InvalidStateError") {
    return "This device already has a Posty passkey for this account.";
  }
  return e instanceof Error ? e.message : "Something went wrong. Try again.";
}

/**
 * Confirm it's you with a passkey, unless this session did in the last 5
 * minutes. Call it before the real action, so nothing typed is lost.
 */
export async function ensureStepUp(): Promise<{ error?: string }> {
  let response: AuthenticationResponseJSON;
  try {
    const res = await stepUpOptions();
    if (!res.options) return {};
    assertPasskeys();
    const cred = (await navigator.credentials.get({
      // Reason: the lib's JSON types differ from the DOM's only in unused extensions.
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(res.options as PublicKeyCredentialRequestOptionsJSON),
    })) as PublicKeyCredential;
    response = cred.toJSON() as AuthenticationResponseJSON;
  } catch (e) {
    return { error: passkeyError(e) };
  }
  return stepUp(response);
}
