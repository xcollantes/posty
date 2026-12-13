# Connecting DeviantArt

Posty publishes one image per post as a deviation, through a developer app
that you own. The post's text becomes the description.

**Before you start:** your DeviantArt email address must be verified.

## 1. Register the app

1. Sign in to DeviantArt and open the
   [registration page](https://www.deviantart.com/developers/register). You
   can manage your apps later in
   [Studio](https://www.deviantart.com/studio/apps).
2. Name it, for example `Posty`.
3. Choose the **confidential** client type and the **Authorization Code**
   grant.
4. Under **OAuth2 Redirect URI Whitelist**, add the URI from Posty's Accounts
   page (DeviantArt card → **Redirect URI**). It must match exactly:

   ```
   https://posty.<your-tailnet>.ts.net/api/connect/deviantart/callback
   ```

5. Leave the **Original URLs Whitelist** empty. Posty doesn't use it.

## 2. Copy the credentials

In Posty, open **Accounts**, then **Add app credentials** in the DeviantArt
card. Paste the app's **client_id** and **client_secret** and click
**Save**. Posty asks for your passkey first. Credentials belong to the open
workspace: repeat this in each workspace that uses DeviantArt.

## 3. Connect and test

1. In Posty, open **Accounts** and click **Connect** in the DeviantArt card.
2. Approve access on DeviantArt.
3. In the composer, open the DeviantArt account's panel and enter a
   **Title**. Everything else is optional. Then publish a test post.

Posty loads your gallery folders and subscription tiers when you connect.
After changing them on DeviantArt, click **Refresh** on the Accounts page.

Posty asks for the `basic`, `user`, `browse`, `stash` and `publish` scopes.

## Post options

- **Who can see it**: **Everyone** (the default) or **Subscribers (finish on
  DeviantArt)**, explained below.
- **Tags**, **Mature content** with its reasons, **AI-generated**, and **Keep
  out of third-party AI datasets**. Reasons need a mature level.
- **Deviation details**: character, object, model, artist and location.
- **Gallery**: the folders to add it to, whether it shows in Featured, and
  groups to submit it to. Write each group as `Group / Folder`, one per line.
  You must be allowed to submit to the group.
- **Display**: size, watermark, comments and free download.
- **License and source**: all rights reserved or a Creative Commons license,
  and a link to where the art was first posted.

Premium gallery folders aren't listed. DeviantArt's docs don't say whether
art published into one stays locked.

## Posting to a subscription tier

DeviantArt's API can list your tiers but can't post to one, so you finish
these posts by hand:

1. Set **Who can see it** to **Subscribers** and pick the tiers.
2. Posty uploads the art to Sta.sh as a private draft and stops there. It
   never publishes the draft, so the art can't go public by accident.
3. The post shows as published in Posty, with a note saying what's left to
   do.
4. Open the draft on DeviantArt. Under **Who can see your deviation?**,
   choose **Your subscribers** and the tiers, then submit it.

The draft carries the title, description, tags, source link and AI labels.
Set the mature level, gallery, display and license options on DeviantArt.

## Publishing accepts DeviantArt's policies

Every public post tells DeviantArt that you accept its
[Submission Policy](https://www.deviantart.com/about/policy/submission/) and
Terms of Service (`agree_submission` and `agree_tos`). Read both before you
connect an account. Don't publish through Posty if you don't accept them.

## Limits

- Every post needs exactly one JPEG, PNG or GIF. Text-only posts, several
  images and video aren't supported.
- A title is required, up to 50 characters.
- Descriptions are capped at 5,000 characters in Posty.
- Tags can use only letters, numbers and underscores.
- Access tokens last an hour and are renewed automatically. Refresh tokens
  last 3 months, and the worker renews them in the background. If one lapses,
  the Accounts page asks you to reconnect.
- To add a second account, switch accounts on DeviantArt in this browser
  first.

API details were checked against DeviantArt's docs on 2026-12-12, but no real
post has been made yet. Those docs don't confirm the title and description
limits, or which numbers stand for each display size and each deviation
detail. Publish a test post before relying on them.

## Troubleshooting

- **No folders or tiers in the composer**: click **Refresh** on the Accounts
  page.
- **`no group called` or `has no folder called`**: check the spelling on the
  group's page. Nothing was uploaded.
- **DeviantArt rejects the redirect URI**: copy it again from the Accounts
  page (step 1). Only an exact match works.
- **`unverified_account`**: verify your email address on DeviantArt, then try
  again.
- **The post failed and an unused item appeared in Sta.sh**: the upload worked
  but publishing didn't. Delete the item if you don't want it.
