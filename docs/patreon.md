# Connecting Patreon

Patreon's API can't create posts, so Posty can't publish there for you.
Instead, Posty schedules the post with its tiers and settings and reminds you
when it's due. You paste it into Patreon, then click **Mark as posted**.

**Before you start:** you need a Patreon creator page and a verified email.

## 1. Register a client

1. Sign in to Patreon and open
   [Clients & API Keys](https://www.patreon.com/portal/registration/register-clients).
2. Create a client, name it (for example `Posty`) and choose API version 2.
3. Add the redirect URI from Posty's Accounts page (Patreon card → **Redirect
   URI**). It must match exactly:

   ```
   https://posty.<your-tailnet>.ts.net/api/connect/patreon/callback
   ```

## 2. Copy the credentials

In Posty, open **Accounts**, then **Add app credentials** in the Patreon
card. Paste the **Client ID** and **Client secret** and click **Save**. Posty
asks for your passkey first. Credentials belong to the open workspace: repeat
this in each workspace that uses Patreon.

You don't need the creator's access token that Patreon shows on the same
page.

## 3. Connect

1. In Posty, open **Accounts** and click **Connect** in the Patreon card.
2. Approve access on Patreon. Posty asks only to read your page and its
   tiers, not your members or posts.

## 4. Turn on reminders

Set `NOTIFY_WEBHOOK_URL` in `.env` to a Slack- or Discord-compatible webhook
and restart Posty. Without it, the only reminder is the **finish by hand**
label on the **Posts** page.

## When a post is due

1. Open the link in the reminder, or click **finish by hand** next to the
   post under **Posts → Scheduled**.
2. Click **Open Patreon**. Copy the title and text across, download the
   files, and set who can see the post.
3. Publish it on Patreon, then click **Mark as posted** in Posty.

The post stays under **Scheduled** until you do. If you move it to another
time on the calendar, Posty reminds you again then.

## Post options

These are notes for you: nothing is sent to Patreon.

- **Title**: required.
- **Who can see it**: **Everyone**, **All paid members** or **Selected
  tiers**. There's no default, so you choose for every post.
- **Tiers**: only for **Selected tiers**. After changing tiers on Patreon,
  click **Refresh** on the Accounts page.
- **Tags**: separate several with commas.
- **Preview text**: what people who can't open the post see.
- **Video or link to embed**: a web address.

## Limits

- Analytics don't include Patreon posts, and Posty doesn't keep a link to
  them.
- Posty can't tell whether you published the post, or with which tiers.
- To add a second account, switch accounts on Patreon in this browser first.

API details were checked against Patreon's docs on 2026-12-13, but no real
account has been connected yet.

## Troubleshooting

- **"This Patreon login has no creator page"**: create a page on Patreon,
  then connect again.
- **Reconnect needed**: the login lapsed. Reminders still work, but tiers
  can't be refreshed until you connect again.
