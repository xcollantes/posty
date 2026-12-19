# Connecting networks

Bluesky, Mastodon, Telegram, Discord, SubscribeStar and XenForo forums connect
from Posty's **Accounts** page in a minute. Every other network needs a
developer app that you create once and own.
Pick a guide:

| Network                           | You need                                      |
|-----------------------------------|-----------------------------------------------|
| [Facebook Pages](facebook.md)     | a Facebook Page you manage                    |
| [Instagram](instagram.md)         | a Business or Creator account                 |
| [Threads](threads.md)             | a Threads profile                             |
| [X](x.md)                         | prepaid API credits                           |
| [LinkedIn](linkedin.md)           | a LinkedIn Company Page (a placeholder works) |
| [Pinterest](pinterest.md)         | a Pinterest business account                  |
| [YouTube](youtube.md)             | a Google Cloud project                        |
| [Google Business Profile](google-business.md) | Google's approval, and a verified profile |
| [TikTok](tiktok.md)               | a TikTok account                              |
| [DeviantArt](deviantart.md)       | a DeviantArt account with a verified email    |
| [Fanvue](fanvue.md)               | a Fanvue creator account                      |
| [Patreon](patreon.md)             | a Patreon creator page (reminders only)       |
| [Bluesky](#bluesky)               | an app password                               |
| [Mastodon](#mastodon)             | your instance's name                          |
| [Telegram](#telegram)             | a bot, made in Telegram                       |
| [Discord](#discord)               | a webhook, made in the channel's settings     |
| [SubscribeStar](#subscribestar)   | your page's address (reminders only)          |
| [XenForo forums](#xenforo-forums) | your forum username and password              |

Instagram, Threads, Facebook video and photos on Google Business Profile also
need the [media bucket](media-bucket.md).

## How every developer app works

1. **Create the app** in the network's developer portal.
2. **Add Posty's redirect URI.** After you approve access, the network sends
   you back to this address. Find it on Posty's **Accounts** page: open
   **Redirect URI** in the network's row and copy it. Until the app's keys
   are saved, it's under **Set up**.

   ![The Redirect URI in the Facebook Page row on the Accounts
   page](images/posty-redirect-uri.png)

   It looks like this, and must match character for character:

   ```
   https://posty.<your-tailnet>.ts.net/api/connect/<network>/callback
   ```

   The redirect happens in your browser, so a host only your tailnet can
   reach works fine.
3. **Paste the app's ID and secret into Posty**: on the Accounts page, open
   **Set up** in the network's row and click **Save**. Posty
   asks for your passkey first, stores them encrypted and never shows them
   again. They belong to the open workspace, so each company can use its own
   app; repeat this in every workspace that uses the network.

   **Set up** turns into **Connect** once they're saved. Switching a workspace
   to a different app later means reconnecting that network's accounts.
4. **Click Connect** on the Accounts page and approve access.

API details in these guides were checked against each network's docs on
2026-11-03.

## Multiple accounts

Every network can have several accounts: click Connect again for each one.

- **Google Business Profile**: one connect adds every location the login
  manages. After adding a location, Connect again.
- **YouTube, Instagram, TikTok, Mastodon**: Posty asks the network to show
  its login or account picker each time, so you can pick another account.
- **X, LinkedIn, Pinterest, DeviantArt, Fanvue, Patreon, Threads**: these use
  whichever account this browser is signed in to. Switch accounts (or sign
  out) on that site first. If you get the same account back, the Accounts page
  says so.
- **Facebook**: one connect adds every Page you grant. To add Pages later,
  Connect again and select them in the dialog.
- **Bluesky**: enter the other handle and its app password.
- **Telegram**: enter the other channel. One bot can post to all of them.
- **Discord**: make a webhook in the other channel and enter its URL.
- **SubscribeStar**: enter the other page's address and tiers.
- In Meta **Development** mode, every extra Instagram or Threads account
  needs its own tester role on the app, the same way you added your first
  one ([Instagram](instagram.md), [Threads](threads.md)).

## Bluesky

No developer app needed.

1. In Bluesky, open **Settings → Privacy and security → App passwords**
   ([direct link](https://bsky.app/settings/app-passwords)) and click
   **Add App Password**. Name it `Posty`.
2. In Posty, open **Accounts**. In the Bluesky row, click **Connect**, enter
   your handle (for example `you.bsky.social`) and the app password, then
   click **Connect** again.

Use an app password, never your main password. On a self-hosted PDS, also
fill in its URL.

## Mastodon

No keys needed.

1. In Posty, open **Accounts**. In the Mastodon row, click **Connect**, enter
   your instance, for example `mastodon.social`, and click **Connect**
   again.
2. Posty registers itself with your instance and sends you there. Sign in
   and click **Authorize**.

Character and media limits are read from your instance. Retries send an
`Idempotency-Key`, so a retry never double-posts.

## Telegram

No developer app needed, only a bot, which is free. Posty posts to channels
and groups as that bot.

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot`
   and answer its questions. Copy the token it gives you. Anyone with the
   token controls the bot, so keep it private.
2. Add the bot to your channel under **Administrators**, and leave **Post
   Messages** on. In a group, add it as a member.
3. In Posty, open **Accounts**. In the Telegram row, click **Connect**, enter
   the token and the channel's `@name`, then click **Connect** again. For a
   private channel, copy the link to any message in it and paste that
   instead. An invite link doesn't work, because bots can't use them.

Each post can go out without a sound, hide its link preview, cover its media
until it's tapped, or block forwarding and saving.

- Text can be 4,096 characters, or 1,024 with photos or videos.
- Up to 10 photos and videos go out together as an album. A GIF has to be on
  its own.
- Videos and GIFs can be 50 MB. Bigger photos are shrunk to fit.
- Analytics has no numbers for Telegram: bots can't read a post's views.

## Discord

No developer app or bot needed. Each webhook posts to one channel. You need
the **Manage Webhooks** permission there.

1. In Discord, open **Edit Channel → Integrations → Webhooks** and click
   **New Webhook**. Its name and picture are what people see on your posts,
   and the name is how Posty lists the account.
2. Click **Copy Webhook URL**. Anyone with the URL can post to the channel,
   so keep it private.
3. In Posty, open **Accounts**. In the Discord row, click **Connect**, paste
   the URL and click **Connect** again.

In a forum channel, fill in **Forum post title**: every post starts a new
one. In any other channel, leave it empty.

- `@everyone`, `@here` and mentions don't notify anyone unless you turn that
  on for the post.
- Text can be 2,000 characters, with up to 10 images and videos. Images keep
  their alt text.
- Each file can be 20 MB, or more if the server has boosts. Bigger images are
  shrunk to fit.
- Analytics counts reactions as likes.

## SubscribeStar

SubscribeStar's API can only read data, and its
[terms](https://subscribestar.adult/tos) ban bots, scripts and browser
automation, even on your own account. The penalty is a permanent ban. So Posty
never contacts SubscribeStar. It schedules the post and reminds you when it's
due, and you paste it in yourself.

No developer app or password needed.

1. In Posty, open **Accounts**. In the SubscribeStar row, click **Connect**.
2. Enter your page's address (`subscribestar.adult` or `subscribestar.art`)
   and your tier names, separated with commas. A name can't contain a comma
   itself. Click **Connect** again.
3. For a message when a post is due, set `NOTIFY_WEBHOOK_URL` in `.env`.
   Without it, the only reminder is the **finish by hand** label on the
   **Posts** page.

When a post is due:

1. Open the link in the reminder, or click **finish by hand** next to the
   post under **Posts → Scheduled**.
2. Click **Open SubscribeStar**, which goes to your page. Copy the text and
   tags across, download the files, and set who can see the post.
3. Publish it there, then click **Mark as posted** in Posty.

- **Who can see it** has no default, so you choose **Everyone** or **Selected
  tiers** for every post.
- There's no title, because SubscribeStar's editor has no box for one. Start
  the text with a heading instead.
- SubscribeStar takes images up to 5 MB and videos up to 250 MB. Posty doesn't
  check this.
- To change your tiers, connect the same page again with the new list.
- Analytics has no numbers for SubscribeStar.

The API and terms were checked on 2026-12-19. The post options haven't been
compared with SubscribeStar's own editor yet.

## XenForo forums

No developer app needed. This works with any XenForo 2 forum (its footer
says "Community platform by XenForo"). Each forum is its own account.

1. In Posty, open **Accounts**. In the XenForo forum row, click **Connect**,
   enter the forum's address (for example `https://forum.example.com`), your
   username or email, and your password, then click **Connect** again.
2. In a post, set **Post to** for the forum account:
   - a thread's URL, to reply in that thread
   - a forum's URL (`/forums/…`), to start a new thread there. Also fill in
     **Thread title**.

Posty logs in the way a browser does and keeps the forum's "stay logged in"
cookie. Your password is stored encrypted, so Posty can log in again when
the forum ends the session. Two-step login isn't supported.

Images are uploaded as attachments and shown full size, with their alt text.
Images over 1 MB are shrunk to JPEG first. One post is one forum message, so
a thread's extra parts aren't sent. A post the forum holds for moderation
still counts as published.

If the forum's flood control asks you to wait, Posty tries again a few
minutes later. Other failures aren't retried, so a post is never sent twice.

Check each forum's rules before you schedule posts there. Many limit
automated posting, and moderators can ban the account.
