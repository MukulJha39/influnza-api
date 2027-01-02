# Creator profiles, services and moderation (Milestone 4)

## Data

| Collection | Purpose |
| --- | --- |
| `niches` | Content niches creators pick (1–3). Admin-managed; seeded with 20 defaults. |
| `serviceCategories` | Deliverable types (Reel, Story, Post, Carousel, Collab Post, Live, UGC Video) with `minPricePaise`/`maxPricePaise` and `requiresPosting` (whether the creator must post on Instagram to complete an order; `false` only for UGC Video). Admin-managed; seeded. |
| `creatorProfiles` | Extended with `bio`, `nicheIds`, `city`, `state`, `languages` and `review` (moderation). |
| `creatorServices` | A creator's priced deliverables: `categoryId`, `title`, `description`, `pricePaise`, `deliveryDays`, `revisionsIncluded`, `status`. |

Languages and Indian states/UTs are fixed lists in `api/src/modules/catalog/catalog.constants.ts`.

Seeding runs on every API start (`ensureCatalogSeeded`). It only inserts missing slugs, so admin renames, price changes and deactivations are kept.

### Money

All amounts are **integer paise** (₹2,500 = `250000`). The website and admin convert typed rupee amounts to paise with string arithmetic, never floating point. Platform limits are ₹100 to ₹10,00,000 per service. Each category can narrow that range.

Orders copy the service title, price, delivery time, revisions and category when booked, so later edits never change an existing order. Archived services are kept for that history. See `orders-payments.md`.

## Profile rules

- Bio up to 1000 characters. At least 50 are needed to submit.
- 1–3 active niches, a city (normalised to Title Case) and a state/UT, and 1–5 languages from the list.
- Gender, address, district and contact email are private to the creator and admins. The uploaded photo is public and replaces the Instagram picture.
- `PUT /creators/me` is a partial update. Unknown fields such as `verification` or `review` are rejected.

### Completion checklist (needed to submit)

registration details (photo, email, gender, address, district) · bio · niches · city and state · languages · at least one active service · Instagram verification `pending` or `approved`.

`GET /creators/me` returns the checklist with a percentage and the visibility result.

## Moderation statuses (`review.status`)

```
draft ──submit──▶ submitted ──approve──▶ approved ──suspend──▶ suspended
                     │  ▲                   │                     │
     request_changes │  │ submit            │ request_changes     │ approve (reinstate)
          / reject   ▼  │                   ▼                     ▼
          changes_requested / rejected ◀────┘                  approved
```

| Admin action | Allowed from | Reason needed |
| --- | --- | --- |
| approve | submitted, suspended, approved (only if edited since approval) | no |
| request_changes | submitted, approved | yes, shown to creator |
| reject | submitted | yes, shown to creator |
| suspend | approved | yes, shown to creator |

Approving also requires **approved Instagram verification** and a **complete profile**. The update matches on the previous status, so two admins acting at once cannot both succeed.

If an approved creator edits their profile, it **stays live**, but `review.changedSinceApproval` is set. Admins can filter for these (`?changed=true`, shown as "Edited since approval") and re-approve or request changes. Service edits do not trigger this.

Every creator edit, submission and admin action is written to `auditLogs` (`creator.profile.*`, `creator.service.*`, `catalog.*`). The admin creator detail page shows the profile and verification history.

## Public visibility

A creator is public only when all of these hold (`getVisibility` in `creatorProfile.service.ts`):

1. The user account is `active`.
2. Instagram verification is `approved`. If it was approved through Instagram login, the connection must also be `active` (not revoked, expired or disconnected).
3. The profile review is `approved` (not suspended).
4. At least one service is `active`.

Discovery applies the same rules in a database query (`listedCreatorsPipeline` in `discovery.service.ts`); `discovery.test.ts` checks that the two agree. Pausing or archiving the last active service hides the creator automatically. See `discovery.md`.

## Endpoints

| Method | Path | Who |
| --- | --- | --- |
| GET | `/catalog` | public |
| GET / PUT | `/creators/me` | creator |
| POST | `/creators/me/submit` | creator |
| GET | `/creator-services/mine` | creator |
| POST | `/creator-services` | creator (max 20 non-archived) |
| PUT / DELETE | `/creator-services/:id` | creator (DELETE archives) |
| PATCH | `/creator-services/:id/status` | creator (`active` / `paused`) |
| GET | `/admin/creators?profile=&changed=true` | admin |
| GET | `/admin/creators/:id` | admin (adds niches, services, completion, visibility) |
| PATCH | `/admin/creators/:id/status` | admin (`approve`, `request_changes`, `reject`, `suspend`) |
| GET | `/admin/catalog` | admin |
| POST / PATCH | `/admin/catalog/niches[/:id]` | admin |
| POST / PATCH | `/admin/catalog/service-categories[/:id]` | admin |

Full request and response details are in `api-reference.md`.
