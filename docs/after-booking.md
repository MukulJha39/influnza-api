# Notifications, disputes, ratings, reports and receipts (Milestone 6B)

This builds on the order flow in `orders-payments.md`. Draft file uploads are covered in `uploads.md`.

## Notifications

Every order change notifies the other side (and sometimes both): a new booking, acceptance, balance paid, draft shared, changes requested, approval, completion, each kind of cancellation, refund processed, payout recorded, and dispute updates.

- **In the app:** a bell in the website header shows the unread count (polled every 60 seconds and when the tab becomes visible) and the latest 8 notifications. `/dashboard/notifications` lists them all, with an unread filter and **Mark all read**. Notifications are kept for 180 days.
- **Email and SMS:** every notification can also go by email; the time-sensitive ones (a new booking, acceptance, balance due, draft shared, changes requested, approval, cancellations, reminders, dispute opened or resolved) also go by SMS. A channel is skipped when the user has no email address or phone number on their account.
- **Reminders** before a deadline passes, sent once per order and deadline:

  | Who | What | When |
  | --- | --- | --- |
  | Creator | Accept the booking | 12 hours before `acceptBy` |
  | Brand | Pay the balance | 12 hours before `payBy` |
  | Brand | Review the draft | 24 hours before `reviewBy` |
  | Creator | Deliver the draft | 24 hours before `deliverBy` |

### Providers

`MESSAGING_PROVIDER` chooses how email and SMS are sent:

- `console` (development): prints each message to the API console. Refused in production.
- `none`: in-app notifications only.

There is no real email or SMS provider yet. To add one (for example AWS SES and MSG91), implement the `MessageSender` interface in `src/integrations/messaging/index.ts` (`sendEmail`, `sendSms`) and select it with a new `MESSAGING_PROVIDER` value. Nothing else changes.

### Delivery and retries

`notify()` never throws: a failed email or SMS can't break an order action. The in-app notification is stored first. Email and SMS are sent right away, and each channel's status is recorded (`pending`, `sent`, `failed`, `skipped`). The worker retries pending deliveries older than a minute, up to 5 attempts per channel.

### Endpoints

| | |
| --- | --- |
| `GET /notifications?unread=true&page=&limit=` | The signed-in user's notifications and unread count |
| `GET /notifications/unread-count` | For the badge |
| `POST /notifications/{id}/read` | Mark one read |
| `POST /notifications/read-all` | Mark all read |

## Disputes

Either side can open a dispute from the order page when something goes wrong:

- while work is under way (`in_progress`, `draft_submitted`, `revision_requested`, `approved`), or
- up to **7 days after completion**, as long as the creator has not been paid out.

Brands choose from: not delivered, poor quality, not as briefed, or something else. Creators choose from: brand not responding, work beyond the brief, or something else. A description of at least 20 characters and up to 5 links are required.

**An open dispute pauses the order.** No order actions work, no deadline expires, nothing is auto-approved, and the order is left out of payouts. Both sides and admins write in one thread, which everyone in the dispute can read. Each new message notifies the others.

Admins resolve it from **Disputes** in the admin portal with a note of at least 10 characters, which both sides see:

| Outcome | Effect |
| --- | --- |
| Continue | The order goes on from where it was. A deadline that has passed or is close is extended: 48 hours to deliver, 72 hours to review or post. |
| Complete | The order is completed and the creator is owed the full price (it appears under **Payouts**). |
| Cancel and refund | The order is cancelled (reason `dispute`) and the brand gets back an amount chosen by the admin, from ₹0 up to everything they paid. The creator is not paid. |

Splitting the money (a partial refund to the brand and partial pay to the creator) is not supported. Only one dispute can be open per order at a time.

### Endpoints

| | |
| --- | --- |
| `GET /orders/{id}/dispute` | The order's dispute and thread (brand or creator of the order) |
| `POST /orders/{id}/dispute` | Open one: `{ reason, description, links }` |
| `POST /orders/{id}/dispute/messages` | Add a message: `{ text, links }` |
| `GET /admin/disputes?status=open` | List, oldest open first |
| `GET /admin/disputes/{id}` | Thread, order, contacts and `maxRefundPaise` |
| `POST /admin/disputes/{id}/messages` | Admin reply |
| `POST /admin/disputes/{id}/resolve` | `{ outcome, refundPaise?, note }` |

Opening a dispute and sending a message are limited to 30 per 15 minutes per IP.

## Ratings and reviews

After an order is completed, the brand can rate the creator once, within 30 days: 1 to 5 stars and an optional comment of up to 1,000 characters. They can't rate while a dispute is open.

- The creator's average (one decimal) and count are shown on their public page and on search cards, and creators can sort by **Top rated**. Creators see their rating on their dashboard.
- Public reviews show the brand's first name and last initial ("Priya S.") and the service.
- Admins can hide a review with a reason (kept in the audit log) under **Reviews**, and restore it later. Hidden reviews don't count toward the rating.

| | |
| --- | --- |
| `POST /orders/{id}/review` | Brand rates a completed order: `{ rating, comment? }` |
| `GET /discovery/creators/{id}/reviews` | Public: rating, star breakdown and visible reviews |
| `GET /admin/reviews?hidden=&maxRating=` | Moderation list |
| `PATCH /admin/reviews/{id}` | `{ hidden, reason? }` (a reason is required to hide) |

## Reports

**Reports** in the admin portal covers a date range in India time (default: the last 30 days; at most 366 days):

- **Collected**: booking and balance payments received.
- **Refunded**: refunds processed in the range.
- **Revenue**: the platform fee on orders completed in the range, plus amounts kept from orders cancelled in the range (for example a booking amount kept after an unpaid balance).
- **Creator earnings**: the service price of orders completed in the range.
- **Orders**: placed (and their value), completed and cancelled.
- **Paid out**: payouts recorded.
- **Right now**: owed to creators, money held on active orders, open disputes.
- Collected and revenue per day, and the top 10 creators and brands.

**Download orders CSV** exports orders placed in the range, one row each, with amounts in rupees (at most 10,000 rows). Cells are escaped so spreadsheets can't run them as formulas. The Overview page shows the last 30 days at a glance.

| | |
| --- | --- |
| `GET /admin/reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD` | The figures above |
| `GET /admin/reports/orders.csv?from=&to=` | CSV download |

## Receipts

Brands get a receipt for each payment (booking and balance) from the order page. `/dashboard/receipts/{paymentId}` is a printable page with **Print / Save as PDF**. It shows the business details, who was billed, each order paid for (its order total, with no fee breakdown), the total, the payment method and Razorpay reference, and any refunds.

Receipts are **not tax invoices**; GST is not calculated. The business details (legal name, address, billing email and an optional GSTIN shown for reference) are set by admins under **Commission → Receipt details**. Until a legal name is set, receipts use "Influenzaa".

| | |
| --- | --- |
| `GET /receipts/{paymentId}` | The brand's own receipt |
| `GET /admin/reports/receipts/{paymentId}` | Any receipt (admins) |

## Worker

The worker's 5-minute sweep (needs Redis) now also:

1. sends deadline reminders,
2. retries email and SMS deliveries,
3. deletes uploads that were never attached to a draft (after 24 hours).

Without the worker, deadlines, reminders, retries and clean-up all wait until it runs. Orders, disputes and in-app notifications still work.

## Postman

Folders **Notifications**, **Draft uploads**, **Disputes**, **Reviews**, **Receipts**, **Admin disputes**, **Admin reviews** and **Admin reports** are in the collection. Requests save `uploadId`, `draftId`, `notificationId`, `disputeId` and `reviewId` for the requests after them. With local storage, the upload request's response contains a `target.url` you can `PUT` a file to from Postman (binary body, with the same `Content-Type`).
