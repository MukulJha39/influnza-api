# Instagram connection and creator verification (Milestone 3)

Influenzaa uses Meta's **Instagram API with Instagram Login** (Business Login for Instagram). Creators sign in with their Instagram account directly; no Facebook Page is needed. It only works for **professional accounts** (Creator or Business). Personal accounts are rejected with a message explaining how to switch.

All Meta code lives in `api/src/integrations/instagram/`. The rest of the API only uses the `InstagramClient` interface there, so other platforms can be added later without touching marketplace code.

## What we read

| Permission | Used for |
| --- | --- |
| `instagram_business_basic` | Username, name, account type, profile picture, bio, follower/following/post counts, recent posts (caption, type, link, likes, comments) |
| `instagram_business_manage_insights` | Account insights over the last 28 days: reach, views, accounts engaged, total interactions |

We never post, read messages or comments, or download media files. Media rows store metadata and Instagram's links only. If insights aren't granted, profile data still syncs and the screens say "insights not granted".

Engagement rate = average (likes + comments) over the 12 most recent posts ÷ followers. It is stored in basis points (260 = 2.60%).

## Flow

1. The website calls `GET /instagram/connect` with the creator's access token. The API stores a single-use **state** (hashed, 10-minute expiry) and sets an httpOnly **nonce cookie** limited to the callback path.
2. The browser goes to Instagram, the creator approves, and Instagram redirects to `GET /instagram/callback`.
3. The callback checks the state (unknown, already used or expired states are rejected) **and** that the nonce cookie belongs to the same browser. It then exchanges the code for a short-lived token and then a 60-day token, checks the account is professional and not linked to another creator, and saves the connection.
4. The first sync runs immediately, verification becomes **pending**, and the browser is sent back to `/dashboard/instagram?result=connected` (or `?result=error&reason=…`).

## Tokens

- Stored **encrypted** (AES-256-GCM, key from `TOKEN_ENCRYPTION_KEY`), never returned by any API response, never logged.
- Refreshed automatically when fewer than `INSTAGRAM_REFRESH_WINDOW_DAYS` (15) days remain, but no more than once a day, because Meta requires a token to be at least 24 hours old before refreshing.
- If a token expires, the connection becomes **expired**. If Meta rejects it (error 190), it becomes **revoked**. In both cases the token is deleted and the creator sees a Reconnect button.

## Background job (`instagram-sync`)

- Runs every hour in the worker (see `setup.md` for how jobs are scheduled). It marks expired tokens, then syncs every connection not synced in `INSTAGRAM_SYNC_INTERVAL_HOURS` (24) or whose token is due for refresh, three at a time.
- A sync refreshes the token if due, then pulls profile, the 25 most recent posts, and insights. A sync that fails on a temporary Meta error stays due, so the next hourly run retries it. If the whole job fails it is retried after 10 minutes.
- The creator's "Refresh data" button syncs right away in the API (allowed once every 5 minutes).
- Run the worker with `npm run worker:dev` (dev) or `npm run worker` (built).

## Connection states

| Status | Meaning | Creator sees |
| --- | --- | --- |
| `active` | Token valid | Stats, recent posts, Refresh, Disconnect |
| `revoked` | Removed in Instagram settings, token rejected, or data-deletion request | Warning + Reconnect |
| `expired` | 60-day token lapsed | Warning + Reconnect |
| `disconnected` | Creator disconnected in Influenzaa | Connect screen |

Disconnecting deletes the token and the stored post copies, and frees the Instagram account so it can be linked again. Insight snapshots are kept for verification history.

**One Instagram account can be linked to only one creator at a time.**

## Verification

| Status | When |
| --- | --- |
| `unverified` | Nothing submitted yet |
| `pending` | Instagram connected, or manual verification requested |
| `approved` / `rejected` | Admin decision; rejection needs a reason, which the creator sees |

- Reconnecting **the same** Instagram account keeps an approval. Connecting **a different** account resets it to pending (audit: `creator.verification.reset`).
- An Instagram-based request can't be approved while the connection is revoked or expired.
- Revoked and expired connections appear in the admin portal (filter "Instagram: Revoked/Expired"). An approval is **not** removed automatically when access is revoked, but a creator verified through Instagram login is **hidden from discovery** while the connection is revoked, expired or disconnected, because their numbers can no longer be refreshed. Reconnecting the same account lists them again without a new review. Manually verified creators are not affected. See `discovery.md`.
- **Manual fallback:** creators who can't connect (for example while Meta app review is pending) submit their handle and approximate followers. An admin checks the public profile and approves or rejects. This is refused once Instagram is connected.
- Every decision is audit-logged (`creator.verification.approved|rejected|manual_submitted|reset`) and shown as history on the admin detail page.

## Meta callbacks (required for app review)

Set these in the Meta app dashboard:

| Setting | URL |
| --- | --- |
| Valid OAuth redirect URI | `https://<api-domain>/api/v1/instagram/callback` (must equal `META_REDIRECT_URI`) |
| Deauthorize callback URL | `https://<api-domain>/api/v1/instagram/meta/deauthorize` |
| Data deletion request URL | `https://<api-domain>/api/v1/instagram/meta/data-deletion` |

Both callbacks verify Meta's `signed_request` with `META_APP_SECRET` and reject anything else. Data deletion removes the token, profile fields, post copies and insight snapshots for that Instagram account. It returns `{ url, confirmation_code }`, and the status is available at `/instagram/data-deletion/<code>`.

## Local development

`INSTAGRAM_PROVIDER=mock` (the default when `META_APP_ID` is empty) skips Meta entirely. "Connect Instagram" goes straight to the callback with a demo professional account, so the whole flow can be clicked through locally. Each creator always gets the same demo account. The website and admin portal both label it as a demo. Production refuses to start with the mock provider.

## Setting up the real Meta app (manual steps)

1. In Meta for Developers, create an app of type **Business** and add the **Instagram** product, then choose **API setup with Instagram login**.
2. Under Business login settings, add the redirect URI and the deauthorize and data-deletion URLs above. Meta requires HTTPS, so for local testing against real Meta use a tunnel (for example ngrok) and set `API_BASE_URL`, `META_REDIRECT_URI` and `WEBSITE_URL` to match.
3. Copy the **Instagram app ID and secret** (not the Facebook app ID) into `META_APP_ID` / `META_APP_SECRET`, and set `INSTAGRAM_PROVIDER=meta`.
4. While the app is in development mode, add test creators as **Instagram testers** (App roles), and have them accept the invite in Instagram (Settings → Website permissions → Tester invites).
5. Submit `instagram_business_basic` and `instagram_business_manage_insights` for **App Review** as early as possible. You'll need a privacy policy URL, a screencast of the connect flow, and business verification. Approval isn't guaranteed; use the manual fallback until it's granted.

## Not verified yet

- The Meta client was written from Meta's current documentation (Graph API version `META_GRAPH_VERSION`, default `v25.0`), but it has **not been run against a real Meta app**, because none exists yet. Automated tests use a fake client. Test with an Instagram tester account as soon as the Meta app exists.
- The hourly sync job was run end-to-end against a local database with no connections due; syncing real accounts in the job needs a Meta app. The sync itself is covered by tests.
