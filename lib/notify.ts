/** Send a message to the Slack- or Discord-compatible NOTIFY_WEBHOOK_URL, if set. Never throws. */
export async function notify(text: string) {
  const hook = process.env.NOTIFY_WEBHOOK_URL;
  if (!hook) return;
  // Slack uses `text`, Discord uses `content`; sending both covers both.
  await fetch(hook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, content: text }),
    signal: AbortSignal.timeout(10_000),
  }).catch((e) => console.log(`${new Date().toISOString()} notify failed: ${e}`));
}
