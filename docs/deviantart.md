# Connecting DeviantArt

Posty publishes one image or video per post as a deviation, through a
developer app that you own. The post's text becomes the description.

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
   page (DeviantArt row → **Redirect URI**). It must match exactly:

   ```
   https://posty.<your-tailnet>.ts.net/api/connect/deviantart/callback
   ```

5. Leave the **Original URLs Whitelist** empty. Posty doesn't use it.

## 2. Copy the credentials

In Posty, open **Accounts**, then **Set up** in the DeviantArt
row. Paste the app's **client_id** and **client_secret** and click
**Save**. Posty asks for your passkey first. Credentials belong to the open
workspace: repeat this in each workspace that uses DeviantArt.

## 3. Connect and test

1. In Posty, open **Accounts** and click **Connect** in the DeviantArt row.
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

DeviantArt's API can list your tiers but can't post to one. Set **Who can see
it** to **Subscribers** and pick the tiers. Posty uploads the art to Sta.sh as
a private draft, and then either you or Posty finishes it.

### By hand (the default)

The post shows as published in Posty, with a note saying what's left to do.
Open the draft on DeviantArt. Under **Who can see your deviation?**, choose
**Your subscribers** and the tiers, then submit it. The draft carries the
title, description, tags, source link and AI labels. Set the mature level,
gallery, display and license options there.

### By Posty, with a sandboxed browser

> Not yet tried on a real account. The steps on DeviantArt's page are guesses,
> so test with a throwaway image first. If a step doesn't match, the draft
> stays private.

The `browser` container opens the draft in Chromium, picks the tiers and sets
the mature level. It submits only if the page then shows **Your subscribers**,
exactly your tiers and the right mature labels. If anything differs, the post
fails with a screenshot in your media library, and you finish it by hand.
Posty never tries to get past a login page or a bot check.

To turn it on, save a signed-in session on your own computer (it needs
Node.js):

```bash
npx playwright@1.66.0 install chromium
npx playwright@1.66.0 open --save-storage=da-session.json \
  https://www.deviantart.com/users/login
```

1. Sign in to the DeviantArt account you connected, then close the window.
2. In Posty, open **Accounts → Tier posts** under that account and upload
   `da-session.json`. Posty asks for your passkey first.
3. Delete the file. It's a login to your account.

Posty never sees your password. It keeps only DeviantArt's cookies, encrypted
with the workspace's key. They still give more control than the API does, so
click **Remove** if you stop using this. When DeviantArt signs the session
out, the post says so: save and upload a new one.

The browser can't set deviation details, gallery folders, groups, display
options or a license. A tier post that uses any of them is left for you to
finish by hand. Posty has no stats for tier posts.

**What it costs:** Chromium runs only during a tier post, one at a time, for up
to 90 seconds. On an Apple silicon Mac the container used about 80 MB idle and
175 MB on a signed-out page, and it's capped at 1 GB. It hasn't been measured
on a Raspberry Pi. The image takes about 900 MB of disk.

Raspberry Pi OS may ship with memory limits off, and then the cap does
nothing. If `docker info` prints `WARNING: No memory limit support`, add
`cgroup_enable=memory cgroup_memory=1` to the end of the single line in
`/boot/firmware/cmdline.txt` and reboot.

**What it can reach:** it has no volumes, keys or open ports, and can't reach
Posty's database or web app. Pages can load only from DeviantArt's own hosts.
The container itself still has ordinary internet and local network access.

## Publishing accepts DeviantArt's policies

Every public post tells DeviantArt that you accept its
[Submission Policy](https://www.deviantart.com/about/policy/submission/) and
Terms of Service (`agree_submission` and `agree_tos`). Read both before you
connect an account. Don't publish through Posty if you don't accept them.

## Limits

- Every post needs exactly one JPEG, PNG, GIF, MP4 or MOV. Text-only posts
  and several files aren't supported.
- **Video is untested.** DeviantArt's API docs don't say whether it accepts
  video. Its help pages limit
  [films](https://www.deviantartsupport.com/kb/en/article/how-do-i-submit-a-film)
  to paid Core members, under 1 GB and 10 seconds to 12 minutes long. Posty
  doesn't check any of that. An upload fails if it takes over 10 minutes, or 5
  for a tier post.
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
- **`Chromium couldn't start`**: run `docker compose logs browser`. The host's
  kernel must allow unprivileged user namespaces, which Chromium's sandbox
  needs.
- **`The tier post may have gone out`**: look on DeviantArt before you click
  Retry, or it could be posted twice.
- **`unverified_account`**: verify your email address on DeviantArt, then try
  again.
- **The post failed and an unused item appeared in Sta.sh**: the upload worked
  but publishing didn't. Delete the item if you don't want it.
- **`Preview image required`**: DeviantArt wants a thumbnail, probably for a
  video. Posty can't send one, so open the item in Sta.sh and submit it there.
