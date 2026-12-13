# Connecting Fanvue

Posty publishes text, images and video to a Fanvue creator account, free or
pay-to-view, through a developer app that you own.

**Before you start:** you need a creator account with a verified email. Fan
accounts can't post, and agencies can't post for their creators through
Posty.

## 1. Create the app

1. Sign in to Fanvue and open the
   [developer area](https://www.fanvue.com/dev). The first time, click
   **Create developer profile**.
2. Click **Create app**, name it (for example `Posty`) and accept the
   developer terms.
3. Under **App details**, set the app type to **API only**. These apps aren't
   listed in Fanvue's store.
4. On the **Authentication** tab, add the redirect URI from Posty's Accounts
   page (Fanvue card → **Redirect URI**). It must match exactly:

   ```
   https://posty.<your-tailnet>.ts.net/api/connect/fanvue/callback
   ```

5. On the same tab, tick these scopes: `read:self`, `read:media`,
   `write:media`, `read:post` and `write:post`.

## 2. Copy the credentials

Fanvue shows the client secret only once, so copy it right away. In Posty,
open **Accounts**, then **Add app credentials** in the Fanvue card. Paste the
**Client ID** and **Client secret** and click **Save**. Posty asks for your
passkey first. Credentials belong to the open workspace: repeat this in each
workspace that uses Fanvue.

## 3. Connect and test

1. In Posty, open **Accounts** and click **Connect** in the Fanvue card.
2. Approve access on Fanvue.
3. Publish a test post to subscribers only.

## Post options

- **Audience**: **Subscribers only** (the default) or **Followers and
  subscribers**.
- **Price (USD)**: locks the post's files until a fan pays, for example
  `9.99`. The minimum is $3.00, and the post needs an image or video. Leave
  it empty for no extra charge.
- **First file is the free teaser**: shows the post's first file before a fan
  pays and locks the rest. It needs a price and at least two files.
- **Collections**: the collections to add the post to. After changing them on
  Fanvue, click **Refresh** on the Accounts page.
- **Expires**: when Fanvue takes the post down. It must be after the post goes
  out.
- **Pin to the top of the profile**: if pinning fails, the post stays up and
  Posty shows a note.
- **First comment**: posted right after publishing, up to 600 characters.
- **Poll**: a question with 2 to 4 answers, open from 1 hour to 7 days or
  until you close it. Write one answer per line, up to 30 characters. Start a
  line with an emoji to use it as the icon. For an image poll, the post's 2
  to 4 images are the answers. A post with a poll can't have a price.

If an option isn't valid, the post fails. It never goes out unlocked
instead.

## Limits

- Text is capped at 5,000 characters, and Fanvue refuses prohibited language.
- Posty waits up to 10 minutes for Fanvue to process the files, then
  publishes. If that fails, files already uploaded stay in your Fanvue vault.
- Analytics show likes and comments. Fanvue reports no view count, and Posty
  doesn't show tips or sales.
- Alt text isn't sent, because Fanvue has no field for it.
- Links to published posts open your profile, because Fanvue doesn't document
  a post's own address.
- To add a second account, switch accounts on Fanvue in this browser first.

API details were checked against Fanvue's docs on 2026-12-12, but no real
post has been made yet. Those docs don't say how many files a post can have
or which image types it takes, so publish a test post before relying on this.

## Troubleshooting

- **`invalid_scope`**: tick every scope from step 1 on the app's
  **Authentication** tab, then connect again.
- **`invalid_client`**: the client secret is wrong or was reset. Save the
  current one in Posty.
- **`unsupported_format` or `video_too_long`**: Fanvue couldn't process the
  file. Nothing was posted.
