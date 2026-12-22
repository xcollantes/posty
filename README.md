# Posty

Write a post once and publish it to Facebook Pages, Instagram, Threads, X,
LinkedIn, Pinterest, YouTube, Google Business Profile, TikTok, DeviantArt,
Fanvue, Bluesky, Mastodon, Telegram, Discord and XenForo forums. For Patreon
and SubscribeStar, which have no way for apps to post, it reminds you when a
post is due and has everything ready to paste. Posty is a self-hosted
scheduler in the spirit of Buffer and Mixpost. It runs in Docker and is
reachable only from your own Tailscale network.

![The Posty composer: one post going to five accounts, with a live
Instagram preview](docs/images/composer.png)

## Highlights

### Scheduling

- **Calendar**: month and week views. Drag a post to move it, or click a day
  to write a post for it. Tags color-code each post.
- **Queue**: set weekly time slots once, then click *Add to queue* and Posty
  picks the next free one. Once there are enough numbers, the Queue page
  suggests the hours your posts did best.
- **Repeat** a post every day, week or month. When one is due, the next is
  added to Scheduled, so you can edit or delete it like any other.
- **Import a CSV** of posts from the Posts page, as drafts or scheduled.
- **Analytics** for any dates, charted and exportable as CSV.
- **Post now, schedule or save a draft**, then find everything under
  Scheduled, Drafts, Published and Failed.

![November in the calendar, with color-tagged posts on most
days](docs/images/calendar.png)

### Posting

- **One post, many accounts**, with a live preview and character counter for
  each network.
- **Tailor each account**: different text or media per account, threads on
  X, Threads, Bluesky and Mastodon, and a first comment.
- **Network options**: Instagram feed, reel or story; Pinterest board;
  YouTube title and visibility; and more.
- **DeviantArt tiers**: an optional [sandboxed
  browser](docs/deviantart.md#posting-to-a-subscription-tier) finishes the
  subscriber posts its API can't.
- **Media checked before it goes out**: image counts, file types and
  Instagram aspect ratios, with alt text and a media library.
- **Safe failures**: Posty never re-posts blindly. A failed post waits for
  you to click Retry, and can ping Slack or Discord.
- **Ideas board**: keep rough text and images in columns, then turn one into
  a post when it's ready.
- **Workspaces**: run several companies from one install. Each gets its own
  accounts, posts, ideas, media, tags, snippets, queue and network apps, with
  a switcher in the header. Add them in **Settings**.
- **Roles and approvals**: owners run everything; members only open the
  workspaces you add them to. A member who can't publish sends posts for
  approval, and each post keeps a history of who did what.
- **Encrypted per workspace**: tokens and app keys are encrypted with a key
  of the workspace's own, wrapped by a master key kept outside the database.
  Changing app keys takes a fresh passkey check, and every change is logged.
- **Post from Claude**: Claude Code can upload images, write and schedule
  posts and manage your ideas over MCP, even from your phone. See
  [Use from Claude](#use-from-claude-mcp).

### Easy setup

- **One command**: `docker compose up -d`. Postgres is the only dependency,
  with no Redis and no open ports.
- **A guide for every network**, step by step with screenshots. Bluesky,
  Mastodon, Telegram and Discord need no developer app at all.
- **Tokens stay fresh**: the worker renews them in the background. Only
  LinkedIn asks you to reconnect, every 60 days.

![The Accounts page with eight connected accounts](docs/images/accounts.png)

## Quick start

You need a machine with Docker and a free [Tailscale](https://tailscale.com)
account.

> **Just trying it out?** Skip Tailscale. Run `cp .env.example .env`, set
> `APP_URL=http://localhost:3000` and `ADMIN_EMAIL`, create the master key
> as in [step 2](#2-configure), then run
> `docker compose -f compose.local.yml up -d --build` and
> `docker compose -f compose.local.yml exec app node dist/scripts/signin-link.mjs you@example.com`,
> and open the link it prints to create your passkey. Instagram, Threads,
> Facebook video and Google photos won't work there.

### 1. Prepare Tailscale

In the [Tailscale admin console](https://login.tailscale.com/admin):

1. On the **DNS** page, turn on **MagicDNS** and **HTTPS Certificates**.
2. In **Access controls**, add the tag to your policy file:

   ```json
   "tagOwners": { "tag:posty": ["autogroup:admin"] }
   ```

3. Under **Settings → Keys**, click **Generate auth key**. Make it
   **reusable**, add the tag `tag:posty`, and copy the key.

### 2. Configure

```bash
git clone https://github.com/xcollantes/posty.git && cd posty
cp .env.example .env
mkdir -p secrets
openssl rand -base64 32 > secrets/app_key   # the master key
chmod 400 secrets/app_key
sudo chown 1000:1000 secrets/app_key        # the containers' user
```

`secrets/app_key` encrypts every stored token and app key. Docker mounts it
into the app and worker as a secret, never as an environment variable. Keep
a copy somewhere safe and apart from your database backups: without it,
every account has to be reconnected.

Fill in these values in `.env`:

| Setting             | Value                                 |
|---------------------|---------------------------------------|
| `APP_URL`           | `https://posty.<your-tailnet>.ts.net` |
| `ADMIN_EMAIL`       | your email                            |
| `POSTGRES_PASSWORD` | any random string                     |
| `TS_AUTHKEY`        | the key from step 1                   |

Your tailnet name is on the DNS page of the admin console, for example
`tail1234.ts.net`. The `posty` part comes from `TS_HOSTNAME`.

### 3. Start

```bash
docker compose up -d --build
```

Posty signs in with passkeys, not passwords. Get a one-time link to create
your first one:

```bash
docker compose exec app node dist/scripts/signin-link.mjs you@example.com
```

Open the link on a device on your tailnet and create the passkey (Touch ID,
Face ID, Windows Hello, a password manager or a security key). The link
works once and expires after 7 days. Add a passkey for each of your other
devices in **Settings → Passkeys**.

To add someone, enter their email in **Settings → Add a user**, pick their
role and send them the link it shows. Until they create a passkey, **New sign-in link** next to
their name replaces a lost or expired link. Once someone has a passkey, only
the `signin-link` command on the server can make them a link, so no Posty
user can add a passkey to another's account.

| Role                           | Can                                        |
|--------------------------------|--------------------------------------------|
| Owner                          | Everything, in every workspace             |
| Member, publishes and approves | Write, schedule and approve posts          |
| Member, writes                 | Write posts, which wait for approval       |

Members get one of the two levels per workspace. Only owners connect accounts
and manage app credentials, workspaces and users. Set `NOTIFY_WEBHOOK_URL` to
hear about posts waiting for approval. Everyone who had a login before roles
existed becomes an owner.

### 4. Set up media hosting (Instagram, Threads, Facebook video, Google)

Meta and Google Business Profile fetch media by URL, so Posty needs a private
Google Cloud Storage bucket for these four. Follow
[docs/media-bucket.md](docs/media-bucket.md), then paste the bucket and key
into **Accounts → Media bucket** in each workspace that uses them. Skip this
step if you don't use them.

### 5. Connect your accounts

Open **Accounts** in Posty. Bluesky, Mastodon, Telegram, Discord,
SubscribeStar and XenForo forums connect right there. Every other network
needs a developer app first:

| Guide                                             | You need                          |
|---------------------------------------------------|-----------------------------------|
| [Facebook Pages](docs/facebook.md)                | a Facebook Page you manage        |
| [Instagram](docs/instagram.md)                    | a Business or Creator account     |
| [Threads](docs/threads.md)                        | a Threads profile                 |
| [X](docs/x.md)                                    | prepaid API credits               |
| [LinkedIn](docs/linkedin.md)                      | a LinkedIn Company Page           |
| [Pinterest](docs/pinterest.md)                    | a Pinterest business account      |
| [YouTube](docs/youtube.md)                        | a Google Cloud project            |
| [Google Business Profile](docs/google-business.md) | Google's approval first          |
| [TikTok](docs/tiktok.md)                          | a TikTok account                  |
| [DeviantArt](docs/deviantart.md)                  | an account with a verified email  |
| [Fanvue](docs/fanvue.md)                          | a Fanvue creator account          |
| [Patreon](docs/patreon.md) (reminders only)       | a Patreon creator page            |
| [Bluesky](docs/networks.md#bluesky)               | an app password, no developer app |
| [Mastodon](docs/networks.md#mastodon)             | your instance's name, no app      |
| [Telegram](docs/networks.md#telegram)             | a bot you make in Telegram        |
| [Discord](docs/networks.md#discord)               | a webhook for the channel         |
| [SubscribeStar](docs/networks.md#subscribestar)   | your page's address (reminders)   |
| [XenForo forums](docs/networks.md#xenforo-forums) | your forum login, no app          |

Each guide tells you which keys to paste into **Accounts → App
credentials**. They're stored per workspace, so each company can use its own
apps. Posty asks for your passkey before saving them, and never shows them
again.

### 6. Add queue times (optional)

On the **Queue** page, add the weekly times you like to post. *Add to
queue* in the composer then fills the next free slot.

![The Queue page with weekday time slots and the next free
times](docs/images/queue.png)

### Check that nothing is public

From a device **outside** your tailnet, this should get no answer:

```bash
curl -I https://posty.<your-tailnet>.ts.net/
```

If you turned on Funnel for
[cloud sessions](#from-claude-code-cloud-sessions), `/` returns `404`
instead and `/api/mcp` returns `401`.

## Use from Claude (MCP)

Posty serves an [MCP](https://modelcontextprotocol.io) endpoint at
`/api/mcp`, so Claude Code (or any MCP client on your tailnet) can do most of
what the UI does. Each token belongs to one workspace and to the user who made
it: it can't reach another workspace, and can't do more than that user can. A
member who needs approval needs it here too, and a **drafts only** token can't
schedule, publish or change anything past a draft. What a token changes shows
in the post's history under the token's name. Removing one of your passkeys, or
signing in with a sign-in link, revokes your tokens along with your sessions.

| Area       | Tools                                                                                                                   |
|------------|-------------------------------------------------------------------------------------------------------------------------|
| Workspaces | `list_workspaces`                                                                                                       |
| Accounts   | `list_accounts` (limits, options, queue, tags and the current time)                                                     |
| Posts      | `list_posts`, `get_post`, `create_post`, `edit_post`                                                                    |
| Going out  | `publish_post`, `retry_post`, `delete_post`                                                                             |
| Media      | `list_media`, `upload_media_from_url`, `get_media_upload_url`, `update_media`, `delete_media`                           |
| Metrics    | `get_post_metrics`                                                                                                      |
| Snippets   | `list_snippets`, `create_snippet`, `update_snippet`, `delete_snippet`                                                   |
| Queue      | `add_queue_slots`, `delete_queue_slot`                                                                                  |
| Ideas      | `list_ideas`, `create_idea`, `update_idea`, `delete_idea`, `list_idea_groups`, `create_idea_group`, `delete_idea_group` |

`publish_post`, `retry_post` and the delete tools are marked destructive, and
are separate from `create_post`, so you can auto-allow drafting and still be
asked before anything goes live now. A schedule a minute away has the same
effect, so treat this as a convenience, not a security boundary.

Connecting accounts, tags, workspaces and settings stay in the UI.

### Images and files

- **From the web**: `upload_media_from_url` downloads a public URL. It refuses
  private addresses, including your tailnet.
- **From your machine**: `get_media_upload_url` returns a `curl` command that
  works for 15 minutes. Claude runs it with your file's path and gets a
  `mediaId` back.

Both take JPEG, PNG, WebP, GIF, MP4 or MOV, up to 1 GB. The type is read from
the file itself. Videos added this way have no dimensions or duration on
record, because only the browser can read those.

### Setup

1. In **Settings → MCP tokens**, pick a workspace and make a token. It's shown
   once. For another workspace, make another token and add it as a second
   server, such as `posty-acme`.

2. On a machine on your tailnet, add the server to Claude Code:

   ```bash
   claude mcp add --transport http --scope user posty \
     https://posty.<your-tailnet>.ts.net/api/mcp \
     --header "Authorization: Bearer <token>"
   ```

   Coming from `MCP_TOKEN` in `.env`? It still works in this version, for
   every workspace, and stops in the next one. Make tokens for what uses it,
   then blank it and run `docker compose up -d`.

3. **From your phone**: on that machine, run `claude remote-control` (or
   set `"remoteControlAtStartup": true` in `~/.claude/settings.json`). In
   the Claude app, open **Code**, pick the session and ask, for example,
   "queue a Bluesky post saying …". Claude runs on your machine, so it
   reaches posty over the tailnet. The machine has to stay awake.

### From Claude Code cloud sessions

Cloud sessions and custom connectors in the Claude chat app connect from
Anthropic's servers, which aren't on your tailnet. To let cloud sessions
in, turn on [Tailscale Funnel](https://tailscale.com/kb/1223/funnel).
Funnel opens the whole host to the internet, but Posty answers only
`/api/mcp`, which needs the token, and `/media/*` there. Everything else
returns `404`.

1. Make a separate token for the cloud (step 1 above), and tick **Drafts only**
   unless it has to publish. Anyone who has it can do what it can, until you
   revoke it. Blank the old `MCP_TOKEN` if you have one.
2. In the Tailscale admin console, under **Access controls**, allow Funnel
   for the tag:

   ```json
   "nodeAttrs": [{ "target": ["tag:posty"], "attr": ["funnel"] }]
   ```

3. Add `TS_SERVE_CONFIG=/config/serve-funnel.json` to `.env`, then run
   `docker compose up -d`.
4. At [claude.ai/code](https://claude.ai/code), edit your cloud
   environment:
   - Add the environment variable
     `POSTY_MCP_URL=https://posty.<your-tailnet>.ts.net/api/mcp`. This
     repo's `.mcp.json` reads it.
   - Under **Network secrets**, add a secret for
     `posty.<your-tailnet>.ts.net` with header `Authorization`, prefix
     `Bearer` and the token as the value. Anthropic's proxy adds
     the header, so the token never enters the session.
5. Start a cloud session on this repo and run `/mcp`. `posty-cloud` should
   be connected.

On your own machine, decline the prompt to approve `posty-cloud`. The
`posty` server from step 2 keeps working.

With Funnel on:

- `get_media_upload_url` doesn't work from the cloud, because the upload
  route stays hidden. Use `upload_media_from_url` with a public URL.
- Uploaded files at `/media/<random id>` are public to anyone who has the
  link.
- The app's JavaScript and CSS under `/_next/static/` are public too. They
  hold no secrets.

## Operations

- **Back up** the `pgdata` volume (database) and the `media` volume
  (uploads). Back up `secrets/app_key` too, but **apart from** the database
  dumps: together they decrypt every token and app key.
- **Logs**: `docker compose logs -f worker` shows every publish attempt.
- **Failed posts**: Posty only retries errors that happen before anything
  goes live (rate limits and server errors), at most 3 times. If the worker
  crashes mid-publish, or a post comes due more than an hour late because the
  worker was down, the post is marked *failed* instead. Check the network,
  then click **Retry**.
- **Failure alerts, and reminders to finish Patreon and SubscribeStar posts**:
  set `NOTIFY_WEBHOOK_URL` to a Slack- or Discord-compatible webhook.
- **LinkedIn** tokens can't be renewed by personal apps. A banner asks you to
  reconnect every 60 days.
- **Locked out** (lost every device with a passkey):
  `docker compose exec app node dist/scripts/signin-link.mjs you@example.com`
  prints a fresh sign-in link.
- **Passkeys are tied to `APP_URL`'s hostname.** Changing it (say, renaming
  the tailnet) stops every passkey working; get back in with the
  `signin-link` command above.
- **Photo metadata**: uploads lose their EXIF data, GPS position included.
  Clean images uploaded before Posty did this with
  `docker compose exec app node dist/scripts/strip-metadata.mjs`.
- **Audit log**: every change to app credentials is a row in
  `credential_events`:

  ```bash
  docker compose exec db psql -U posty \
    -c "select * from credential_events order by created_at desc"
  ```

### Upgrading to per-workspace encryption

Versions before the vault kept `APP_KEY` and every network's app keys in
`.env`. To upgrade:

1. Create `secrets/app_key` as in [step 2](#2-configure).
2. Leave `APP_KEY` and the old `*_CLIENT_ID`/`*_CLIENT_SECRET` lines in
   `.env` for this first start, then run `docker compose up -d --build`.
   The app re-encrypts every token with its workspace's key, and copies each
   network's app keys into the workspaces that have accounts on it.
   `docker compose logs app` lists what it did. If `APP_KEY` is wrong or
   missing, nothing changes and the app doesn't start.
3. In each workspace that posts to Instagram, Threads, Facebook video or
   Google Business Profile, paste the bucket and key into **Accounts → Media
   bucket**. The key file isn't imported automatically.
4. Delete `APP_KEY`, the network keys, `INSTAGRAM_CONFIG_ID`,
   `PINTEREST_API_BASE`, `GCS_BUCKET` and `GOOGLE_APPLICATION_CREDENTIALS`
   from `.env`, and `secrets/gcs-key.json`. Restart. The log warns while any
   remain.

Mastodon registers a new app per workspace on the next connect; connected
Mastodon accounts keep working. Sign-in links and connects in progress during
the upgrade have to be started again.

### Rotate the master key

```bash
openssl rand -base64 32 > secrets/app_key.new
chmod 400 secrets/app_key.new && sudo chown 1000:1000 secrets/app_key.new
docker compose stop app worker
docker compose run --rm --no-deps \
  -v ./secrets/app_key.new:/run/secrets/app_key.new:ro \
  app node dist/scripts/rotate-key.mjs \
  /run/secrets/app_key /run/secrets/app_key.new
sudo mv secrets/app_key.new secrets/app_key
docker compose up -d
```

`rotate-key` re-wraps each workspace's key in one transaction; the tokens
themselves don't change. If it stops halfway, run it again: it skips what's
done. Rotating signs out connects in progress and MCP upload links.

### Lost the master key

Nothing encrypted can be read without it. Reset the encrypted data and
reconnect every account:

```bash
docker compose exec db psql -U posty -c "
  begin;
  update social_accounts set access_token_enc = null, refresh_token_enc = null,
    expires_at = null, needs_reconnect = true, meta = meta - 'appPasswordEnc';
  delete from workspace_credentials;
  delete from workspace_keys;
  commit;"
```

Then create a new `secrets/app_key`, restart, and paste each workspace's app
credentials again.

Upgrading and lost the old `APP_KEY`? Reset only the accounts still on it,
then start again without `APP_KEY`:

```bash
docker compose exec db psql -U posty -c "
  update social_accounts set access_token_enc = null, refresh_token_enc = null,
    expires_at = null, needs_reconnect = true, meta = meta - 'appPasswordEnc'
  where access_token_enc not like 'v1.%' or refresh_token_enc not like 'v1.%'
    or meta->>'appPasswordEnc' not like 'v1.%';"
```

## Known limits

- **Workspaces** are per browser, not per tab, so two tabs follow whichever
  switched last. Uploaded files are private by their random name only: anyone
  who can reach Posty and has a file's link can open it.
- **Queue times** follow the timezone of whoever adds the post, so keep
  everyone in a workspace on the same one in Settings.
- **X** charges per post, and more for posts with links.
- **LinkedIn** posts to your personal profile only. Company Pages need an API
  that LinkedIn grants only to organizations.
- **TikTok** won't review personal apps, so direct posts stay private. Use
  inbox mode and finish the post in the TikTok app.
- **Pinterest** pins are visible only to you until the app gets Standard
  access.
- **Video** isn't transcoded. Upload files that already meet each network's
  specs. Metadata stays in too, so a phone video can hold its GPS position.
- **Untested against live APIs**: the network code follows each network's
  docs (checked 2026-11-03) and has mocked tests. Try each network with a
  real account before relying on it.

## Development

```bash
docker compose -f compose.dev.yml up -d      # Postgres on localhost:5432
cp .env.example .env                         # set APP_URL=http://localhost:3000,
                                             # DATABASE_URL, MEDIA_DIR=./data/media,
                                             # APP_KEY_FILE=./secrets/app_key
mkdir -p secrets && openssl rand -base64 32 > secrets/app_key
npm install
npm run db:migrate                           # migrations + first admin
npm run signin-link you@example.com          # link to create your passkey
npm run dev                                  # UI on :3000
npm run worker                               # publisher (separate terminal)
npm test                                     # unit + DB tests, after db:migrate
npm run typecheck && npm run lint
```

After editing `lib/db/schema.ts`, run `npm run db:generate` to create a
migration.

### How it runs

```
docker compose
├── tailscale  sidecar: :443 → UI (tailnet only)
├── app        Next.js UI + API (shares the sidecar's network)
├── worker     publishes due posts, refreshes tokens, collects metrics
└── db         Postgres (also the job queue, no Redis)
```

### Layout

| Path                            | What                                                     |
|---------------------------------|----------------------------------------------------------|
| `lib/networks/catalog.ts`       | client-safe limits, counters, composer options           |
| `lib/networks/<id>.ts`          | one file per network: connect, publish, refresh, metrics |
| `lib/gcs.ts`                    | signed GCS URLs for media Meta fetches by URL            |
| `lib/vault.ts`, `lib/crypto.ts` | per-workspace keys, encrypted tokens and app credentials |
| `lib/publisher.ts`, `worker.ts` | claim due posts, publish, retry, roll up, sweeps         |
| `lib/accounts.ts`               | token storage and locked refresh                         |
| `lib/posts.ts`                  | save a post (shared by the composer and MCP)             |
| `lib/ideas.ts`                  | the Ideas board                                          |
| `lib/workspaces.ts`             | which workspace this browser has open                    |
| `lib/repeat.ts`                 | when a repeating post goes out next                      |
| `lib/import-posts.ts`           | CSV import                                               |
| `lib/analytics.ts`              | metrics queries, totals, charts and best times           |
| `lib/fetch-remote.ts`           | download a URL without reaching internal addresses       |
| `lib/mcp.ts`, `app/api/mcp/`    | MCP tools and endpoint for LLM clients                   |
| `components/composer/`          | the post editor                                          |
| `app/(app)/`                    | pages; `app/actions/` server actions                     |
| `tailscale/serve.json`          | Serve config for the sidecar                             |
