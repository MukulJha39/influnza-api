# Creator discovery (Milestone 5)

Brands find creators on the website at `/creators` and open a creator's public page at `/creators/{id}`. Anyone can browse; no account is needed. Brands book from the creator page (see `orders-payments.md`); visitors are asked to log in or sign up as a brand first.

## Who is listed

A creator appears in search, and their public page exists, only when all of these hold:

1. The user account is `active`.
2. Instagram verification is `approved`.
3. If it was approved through Instagram login, the Instagram connection is `active`. A revoked, expired or disconnected connection hides the creator until they reconnect, because their numbers can no longer be refreshed. Manually verified creators have no connection and are not affected.
4. The profile review is `approved` (not suspended).
5. At least one service is `active`.

These are the same rules the creator dashboard and admin portal show as "Visible to brands" (`getVisibility` in `creatorProfile.service.ts`). Discovery applies them in a database query (`listedCreatorsPipeline` in `discovery.service.ts`), and `discovery.test.ts` checks that the two agree for every case. Change both together.

Everything is computed from the source collections on each request, so a suspension, paused service or revoked connection takes effect at once (apart from the short caches below).

## What is public

Name, bio, city, state, languages, active niches, active services (title, description, price, delivery time, revisions), Instagram numbers, and up to 9 recent posts (without links to them). Phone, email, internal ids, review and verification details and tokens are never returned; the tests check this.

Instagram numbers depend on how the creator was verified (`instagram.source`):

| Source | Followers | Engagement, average likes, posts |
| --- | --- | --- |
| `instagram` | Synced from the connected account | Synced |
| `manual` | The count the creator gave, checked by an admin | Not available |

Engagement rate is the average likes plus comments on recent posts, divided by followers.

### The Instagram username is locked until booking

A brand sees a creator's username only after paying them a booking amount. Orders are created when that payment succeeds, so the rule is "this brand has an order with this creator that is not cancelled". A cancelled booking locks it again. The rule lives in `creators/creatorIdentity.ts`; everything that returns a username to a brand goes through `unlockedCreators` there.

- `GET /discovery/creators/{id}/instagram` returns the username and link to a brand that unlocked them, and to the creator. The public profile never has them, because it is cached and the same for everyone.
- Cart, applications, followers and orders include `username` only when unlocked. Admins always see it.
- Post links and Instagram media ids are never returned, and searching for a username finds nothing.
- New bios, services, pitches and comments with a username, phone number, email or link are rejected. Older text and Instagram captions are masked with `•••`.
- Phone and email are never shown to brands, before or after booking.

This cannot hide what is inside a picture or video (a watermark, a username in the frame), and a brand can still look a creator up by name.

## Search and filters

`GET /api/v1/discovery/creators`

| Parameter | Meaning |
| --- | --- |
| `q` | Name, city or niche name; never the Instagram username (case-insensitive text, not a pattern) |
| `niche`, `category` | Slugs from `GET /catalog`. An unknown or inactive slug returns no creators |
| `city` | Whole city name, any case. `GET /discovery/filters` lists the cities that have listed creators |
| `state`, `language` | Values from `GET /catalog` |
| `minPricePaise`, `maxPricePaise` | Integer paise |
| `minFollowers`, `maxFollowers` | Uses the synced or checked follower count |
| `sort` | `followers` (default), `engagement`, `price_asc`, `price_desc`, `newest` |
| `page`, `limit` | `limit` is at most 48 (default 24) |

- Category and price filters apply to **the same service**: "reels under ₹5,000" does not match a creator whose cheap service is a story. `startingPricePaise` on each card is the lowest price among the matching services.
- Paused and archived services never list a creator or set a price.
- `engagement` sorts creators without synced engagement (manually verified) last.
- Empty parameters are ignored; invalid ones return `400 VALIDATION_ERROR`.

The website keeps its own short URLs: prices are whole rupees (`minPrice`, `maxPrice`) and followers is a minimum (`followers=10000`). `website/src/lib/discovery.ts` converts them.

## Caching and rate limits

| Endpoint | Cache-Control | Website cache (`use cache`) |
| --- | --- | --- |
| `GET /discovery/creators` | 30 s | 30 s |
| `GET /discovery/creators/{id}` | 60 s | 60 s |
| `GET /discovery/filters` | 5 min | 5 min |

So a suspended creator can stay visible for up to about a minute.

The discovery routes allow 600 requests a minute per IP. The website renders these pages on its server, so all of its requests come from one IP; the website cache keeps that low. Before launch, either put a CDN in front of the API or exempt the website server from this limit. Set `API_INTERNAL_BASE_URL` on the website if its server should reach the API on an internal address.

## Scaling

The search query starts from approved profiles (indexed) and joins users, Instagram connections and services. That is fine up to a few thousand listed creators. Beyond that, keep a denormalized listing document per creator, updated when any of the inputs change, and query that instead.

## Website pages

- `/creators`: search, filters (niche, service, city, language, followers, price, sort) and pages of creator cards. The URL holds the filters, so results can be shared. The form also works without JavaScript.
- `/creators/{id}`: profile, Instagram stats, services cheapest first and recent posts. An unlisted creator shows "This creator isn't available" (marked `noindex`).
- The home page categories, the buyer dashboard search and a listed creator's dashboard link here. Admins see "View public profile" on listed creators (set `VITE_WEBSITE_URL` in the admin portal).
- Instagram images come from Instagram's CDN and expire between syncs; the pages fall back to initials or a placeholder.
