# Campaign posts

Brands post a requirement, an admin approves it, and listed creators apply with their own quote. When a brand hires an applicant, it becomes an order that the creator has already accepted.

## Who can do what

| Who | Can |
| --- | --- |
| Brand (`buyer`) | Create a post, edit it while it is waiting for review or was sent back, close it, shortlist or decline applicants, hire |
| Creator | See open posts and apply, only while **listed** (active account, verified Instagram, approved profile, at least one active service). Others get `403 CREATOR_NOT_LISTED`. |
| Admin | See every post, approve or send back a post waiting for review, close any post that is not closed |

## A post

| Field | Rules |
| --- | --- |
| `title` | 5–120 characters |
| `categoryId` | An active service category (the type of content) |
| `description` | 30–3,000 characters: the brief the hired creator works from |
| `links` | Up to 5 `https` links (product page, references) |
| `coverUploadId` | Optional cover image for the feed (see `feed.md`) |
| `nicheIds`, `languages`, `city` | Optional targeting, shown to creators |
| `budgetMinPaise`, `budgetMaxPaise` | Optional, per creator, in what the brand pays (fee included) |
| `applyBy` | In the future and at most 60 days ahead |
| `creatorsNeeded` | 1–20 |

A brand can have up to 20 posts that are waiting for review or open.

### Statuses

```
pending_review ──approve──▶ open ──close / filled──▶ closed
      │  ▲
  reject  └─ brand edits ─┐
      ▼                   │
   rejected ──────────────┘
```

- **pending_review**: only the brand and admins see it. Editing a post that was sent back returns it here.
- **open**: listed creators see it until `applyBy`. After `applyBy` no one can apply, but the brand can still hire from existing applications.
- **closed**: by the brand, by an admin (with a reason the brand sees), or automatically when `hiredCount` reaches `creatorsNeeded`. Orders already placed are not affected.

## Applications

A creator applies once per post with `pricePaise` (what they earn; within the category's price range), `deliveryDays` (1–60), `revisionsIncluded` (0–5) and a `pitch` (20–1,500 characters).

| Status | Meaning |
| --- | --- |
| `applied` | Waiting for the brand. The creator can edit or withdraw it. |
| `shortlisted` | The brand is interested. The creator can still withdraw. |
| `declined` | The brand passed, optionally with a note the creator sees. |
| `withdrawn` | The creator withdrew. They can apply again while the post is open. |
| `hired` | The brand paid the booking amount; `orderId` links the order. |

## Hiding the platform fee

Brands never see the fee, and creators never see it either:

- An applicant's price shown to the brand is the creator's price plus the fee (`listPriceFor`).
- The brand's budget is shown to creators converted to creator prices (`creatorPriceRange`).
- Admins see both: `creatorPricePaise` and `listedPricePaise`.

## Hiring

`POST /campaigns/applications/{id}/hire` checks that the post is open and not full, the creator is still listed and the category is still active, then starts a booking payment exactly like checkout (the same Razorpay or mock flow; confirm with `/checkout/{paymentId}/verify` or `/mock-pay`). Calling it again for the same application reuses the open payment.

When the payment is confirmed the order is created with a line that carries `campaignId` and `applicationId` instead of `serviceId`. The order starts in `awaiting_payment` with `payBy` 48 hours away (or `in_progress` if nothing is left to pay), and its history shows a `hired` event. The application is marked `hired`, the post's `hiredCount` goes up, and the post closes as `filled` when every place is taken. Both sides are notified. From there it is a normal order (`orders-payments.md`).

## Notifications

| Event | Who |
| --- | --- |
| Post approved or sent back, or closed by an admin | Brand (in app and email) |
| New application | Brand |
| Shortlisted or declined | Creator |
| Hired | Creator ("You're hired") and brand ("pay the balance") |

## Endpoints

All under `/api/v1`. Full request and response details are in `api-reference.md` and the Postman collection.

| Method and path | Who |
| --- | --- |
| `POST /campaigns` | Brand |
| `GET /campaigns/mine`, `GET /campaigns/mine/{id}` | Brand |
| `PUT /campaigns/mine/{id}`, `POST /campaigns/mine/{id}/close` | Brand |
| `PATCH /campaigns/applications/{id}` (`shortlisted` or `declined`) | Brand |
| `POST /campaigns/applications/{id}/hire` | Brand |
| `GET /campaigns/open`, `GET /campaigns/open/{id}` | Listed creator |
| `POST /campaigns/open/{id}/applications` | Listed creator |
| `GET /campaigns/my-applications`, `PUT /campaigns/my-applications/{id}`, `POST /campaigns/my-applications/{id}/withdraw` | Creator |
| `GET /admin/campaigns`, `GET /admin/campaigns/{id}` | Admin |
| `POST /admin/campaigns/{id}/review` (`approve`, or `reject` with a reason of 10+ characters) | Admin |
| `POST /admin/campaigns/{id}/close` (reason of 10+ characters) | Admin |
