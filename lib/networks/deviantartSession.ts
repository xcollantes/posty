// The signed-in DeviantArt session the browser helper uses for tier posts.

/** A cookie as Playwright saves and loads it. */
export type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
};

const NOT_A_SESSION =
  "That isn't a saved DeviantArt session. Upload the file the command in docs/deviantart.md made.";

/** DeviantArt's cookies from a Playwright storage file, if `username` is signed in. */
export function parseSession(
  json: string,
  username: string,
): { cookies: Cookie[] } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(json)?.cookies;
  } catch {
    // Reason: never echo the input, it's a login.
  }
  if (!Array.isArray(raw)) return { error: NOT_A_SESSION };
  const cookies: Cookie[] = raw
    .filter(
      (c) =>
        typeof c?.name === "string" &&
        typeof c.value === "string" &&
        typeof c.domain === "string" &&
        /^\.?([\w-]+\.)*deviantart\.com$/i.test(c.domain),
    )
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: typeof c.path === "string" ? c.path : "/",
      expires: typeof c.expires === "number" ? c.expires : -1,
      httpOnly: c.httpOnly === true,
      secure: c.secure !== false,
      sameSite: ["Strict", "Lax", "None"].includes(c.sameSite) ? c.sameSite : "Lax",
    }));
  const signedIn = usernameOf(cookies);
  if (!signedIn) {
    return { error: "That session isn't signed in to DeviantArt. Sign in before closing the window." };
  }
  if (signedIn.toLowerCase() !== username.toLowerCase()) {
    return { error: `That session is signed in as ${signedIn}, not ${username}.` };
  }
  return { cookies };
}

/** The `userinfo` cookie is "<id>;{json}", URL-encoded. */
function usernameOf(cookies: Cookie[]): string | null {
  const value = cookies.find((c) => c.name === "userinfo")?.value;
  if (!value) return null;
  try {
    const text = decodeURIComponent(value);
    const name = JSON.parse(text.slice(text.indexOf("{"))).username;
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}
