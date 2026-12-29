# Cart, checkout, orders, refunds and payouts (Milestone 6A)

Notifications, disputes, ratings, reports and receipts (6B) are in `after-booking.md`; draft file uploads are in `uploads.md`.

Brands add creators' services to a cart, write one brief, and pay a fixed **booking amount** per service in one Razorpay payment. Each service becomes its own order with its creator. When the creator accepts, the brand pays the **balance** (the rest of the total) within 48 hours, and only then does the work start. The creator shares a draft, makes revisions if asked, and posts the approved content on Instagram. Once the order is completed, an admin pays the creator by bank transfer and records the payout in the admin portal.

Commission reports, disputes, ratings, file uploads for drafts and email/SMS notifications are Milestone 6B.

## Money

All amounts are integer paise.

| Amount | Rule |
| --- | --- |
| Service price | The creator's price. The creator earns all of it. |
| Platform fee | `round(price × feeBps / 10000)`. Default 15% (`1500` basis points). It is built into the listed price brands see (discovery, creator pages, cart, orders, receipts) and never returned to them on its own. Price filters work on listed prices. |
| Total | Price + fee. This is what the brand pays in all. |
| Booking amount | `min(total, bookingAmountPaise)`, paid at checkout. Default ₹500 per service. |
| Balance | Total − booking amount, paid after the creator accepts. `0` when the booking amount covers the total. |

Admins change the fee (0–50%) and the booking amount (₹1–₹1,00,000) in the admin portal under **Commission** (`PATCH /admin/settings`). The values in force at checkout are stored on each order (`feeBps`, `feePaise`, `bookingPaise`, `balancePaise`), so changing them never affects orders already placed.

The cart shows each service's fee and booking amount, the order total, what is paid now and what is paid later. The checkout repeats the calculation on the server from live prices; the browser's numbers are never trusted.

GST is not calculated or invoiced yet. Add it before taking real payments if Influenzaa is GST-registered.

## Refund policy

| What happened | Refund to the brand | Influenzaa keeps |
| --- | --- | --- |
| The brand cancels before the creator accepts | The booking amount | Nothing |
| The creator declines, or does not accept within 48 hours (automatic) | The booking amount | Nothing |
| The creator accepts but the brand cancels or does not pay the balance within 48 hours (automatic) | Nothing | The booking amount |
| The creator declines after the balance is paid (until the first draft) | Everything paid minus the fee | The fee |
| The creator misses the draft or posting date and the brand cancels | Everything paid minus the fee | The fee |
| An admin cancels | Admin chooses: policy (as above), everything paid (full) or nothing (none) | The rest |

Once the creator has shared a draft, the brand cannot cancel on their own: they approve or request a revision. Disputes go to an admin, who can cancel with any refund choice.

Refunds are partial Razorpay refunds (`POST /payments/{id}/refund`). An order's refund is split into `refund.parts`: first from the balance payment, then from the order's share of the booking payment, so one order can have up to two refunds. `refund.status` is `processed` when every part is, and `failed` if any part failed. Razorpay returns the money to the card, UPI or bank account used, usually in 5–7 working days.

If a balance payment arrives after its order was cancelled (for example the brand paid just as the 48 hours ran out), it is refunded in full automatically.

## Order lifecycle

| Status | Meaning | Who acts next | Deadline |
| --- | --- | --- | --- |
| `awaiting_acceptance` | Booking amount paid, waiting for the creator | Creator: accept or decline. Brand may cancel | `acceptBy` = paid + 48 h. Missed: cancelled, booking amount refunded |
| `awaiting_payment` | Accepted, balance due | Brand pays the balance or cancels. Creator may still decline | `payBy` = accepted + 48 h. Missed: cancelled, booking amount kept |
| `in_progress` | Fully paid, work started | Creator shares a draft (link) or declines | `deliverBy` = balance paid + delivery days. Missed: the brand may cancel |
| `draft_submitted` | Draft shared | Brand approves or requests a revision | `reviewBy` = shared + 72 h. Missed: approved automatically |
| `revision_requested` | Brand asked for changes | Creator shares a new draft | `deliverBy` is moved to at least 72 h after the request |
| `approved` | Draft approved, Instagram posting required | Creator shares the live post link | `postBy` = approved + 72 h. Missed: the brand may cancel |
| `completed` | Done | — | — |
| `cancelled` | Cancelled, see `cancellation.reason` and `refund` | — | — |

When the booking amount covers the whole total, accepting goes straight to `in_progress`.

Services whose category has `requiresPosting: false` (the seeded **UGC Video**) skip `approved`: approving the draft completes the order. Admins set this per category under **Catalog**.

Revisions: the brand can request as many revisions as the service includes (`revisionsIncluded`). After that they can only approve.

Every change is a single conditional database update on the current status, so two clicks, a click racing the timer, or the browser racing the webhook cannot both succeed. Each order keeps an `events` timeline and every action is written to the audit log.

The API returns `actions` on each order (for example `["accept", "decline"]`) for the signed-in side, and the website shows exactly those buttons.

## Deadlines worker

The worker (`npm run worker:dev`) runs the `orders-sweep` job every 5 minutes (`processDueDeadlines`):

1. Cancels and refunds orders not accepted by `acceptBy`.
2. Cancels orders whose balance was not paid by `payBy` (the booking amount is kept).
3. Approves drafts not reviewed by `reviewBy`.
4. Retries refunds that did not reach Razorpay (network errors, a crash mid-refund), including refunds of late balance payments.
5. Sends deadline reminders, retries email and SMS, and deletes unused uploads (6B, see `after-booking.md`).

Orders with an open dispute are skipped: their deadlines do not expire and their drafts are not auto-approved.

Without the worker, nothing expires on time: orders still work, but timeouts and auto-approval wait until it runs. Late delivery is never automatic; it only lets the brand cancel.

## Razorpay

The API talks to the [Orders API](https://razorpay.com/docs/api/orders/) directly (no SDK). The website opens [Razorpay Checkout](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/) with the order id the API created.

### Flow

1. `POST /checkout` with the brief. The API snapshots the cart, creates a Razorpay order for the sum of the booking amounts and returns `gateway.orderId` and `gateway.keyId`.
2. The website opens Checkout. When the brand pays, Checkout returns `razorpay_payment_id`, `razorpay_order_id` and `razorpay_signature`.
3. `POST /checkout/{id}/verify` with those three. The API checks the signature (HMAC-SHA256 of `order_id|payment_id` with the key secret), fetches the payment from Razorpay, checks the order id and amount, captures it if it is only authorized, and creates the orders.
4. Razorpay also calls the webhook (`payment.captured` / `order.paid`). If the browser closed before step 3, the webhook creates the orders instead. Both paths are idempotent: one order per payment line, whichever arrives first.

Bought services are removed from the cart; anything added during payment stays.

The balance uses the same flow: `POST /orders/{id}/pay` creates a Razorpay order for the balance (`kind: "balance"`) and returns the same session shape, which is confirmed through `POST /checkout/{id}/verify` (or `mock-pay`) and the same webhook. Paying moves the order to `in_progress`. Calling it again reuses the open payment.

### Setup

1. Create a Razorpay account and switch the dashboard to **Test mode**.
2. **Account & Settings → API Keys**: generate a key pair. Put them in `api/.env` as `RAZORPAY_KEY_ID` (`rzp_test_…`) and `RAZORPAY_KEY_SECRET`.
3. **Webhooks → Add new webhook**:
   - URL: `https://<api-domain>/api/v1/payments/razorpay/webhook`. Razorpay must reach it over the internet; locally use a tunnel such as ngrok or cloudflared.
   - Secret: a long random string. Put the same value in `RAZORPAY_WEBHOOK_SECRET`.
   - Events: `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`.
4. Restart the API. `PAYMENT_PROVIDER` defaults to `razorpay` when `RAZORPAY_KEY_ID` is set.
5. Pay with Razorpay's [test cards or UPI ids](https://razorpay.com/docs/payments/payments/test-card-details/).

For live payments, complete Razorpay KYC, create live keys and a live webhook, and set them in production.

The webhook checks `X-Razorpay-Signature` (HMAC-SHA256 of the raw body with the webhook secret) and rejects anything else with `400`. It answers `200` to events it does not handle, so Razorpay does not retry them.

### Mock provider (local development)

Without Razorpay keys the API uses a mock provider (`PAYMENT_PROVIDER=mock`). If `PAYMENT_PROVIDER=razorpay` is set without all three Razorpay values, the API refuses to start. Tests always use the mock. Checkout creates a fake order and the website shows **Complete test payment** instead of opening Razorpay; that calls `POST /checkout/{id}/mock-pay`. Refunds complete immediately. The mock is refused in production, and `mock-pay` returns `404` when Razorpay is in use.

## Endpoints

| Method | Path | Who |
| --- | --- | --- |
| GET | `/cart` | Brand |
| POST | `/cart/items` | Brand (`serviceId`; max 10 services) |
| DELETE | `/cart/items/{serviceId}` | Brand |
| POST | `/checkout` | Brand (`brief.requirements` 20–3000 characters, `brief.links` up to 5 https links) |
| GET | `/checkout/{id}` | Brand |
| POST | `/checkout/{id}/verify` | Brand |
| POST | `/checkout/{id}/mock-pay` | Brand, mock provider only |
| GET | `/orders`, `/orders/{id}` | Brand or creator (their own orders) |
| POST | `/orders/{id}/accept`, `/decline`, `/drafts`, `/live` | Creator |
| POST | `/orders/{id}/pay` | Brand (balance, in `awaiting_payment` before `payBy`) |
| POST | `/orders/{id}/approve`, `/request-revision`, `/cancel` | Brand |
| POST | `/payments/razorpay/webhook` | Razorpay (signed) |
| GET | `/admin/orders`, `/admin/orders/{id}` | Admin |
| POST | `/admin/orders/{id}/cancel`, `/retry-refund` | Admin |
| GET / PATCH | `/admin/settings` | Admin (`platformFeeBps`, `bookingAmountPaise`) |
| GET / PUT | `/payouts/account` | Creator (bank account details) |
| GET | `/payouts/earnings` | Creator |
| GET | `/admin/payouts/owed`, `/admin/payouts/owed/{creatorId}` | Admin |
| GET / POST | `/admin/payouts` | Admin (history; record a payout) |

Full request and response details are in `api-reference.md`.

What each side sees:

- **Creators** see what they earn (`earningsPaise`), whether it has been paid out (`payoutStatus`), the brand's name and the brief. They never see the brand's contact details, the fee, the booking amount or the refund.
- **Brands** see the price, fee, total, booking amount, balance, what they have paid and the refund, and the creator's name and Instagram username (once the booking amount is paid, and until the order is cancelled; see `discovery.md`). They never see the creator's contact details.
- **Admins** see everything, including both sides' contact details, both payments, Razorpay ids, refund parts and refund errors.

## Payouts to creators

Influenzaa pays creators by hand; the portal keeps the record.

1. The creator adds a bank account (holder name, 9–18 digit account number, IFSC) under **Earnings** (`/dashboard/earnings`). UPI is not accepted for now; details saved as UPI before this change still show and can still be paid, and the creator is asked to replace them with a bank account. The account number is encrypted (AES-256-GCM with `ENCRYPTION_KEY`); creators and the owed list only ever see the last four digits.
2. Completed orders that have not been paid out appear in the admin portal under **Payouts**, grouped by creator. Each creator is owed the full service price of those orders.
3. The admin opens a creator, sees the full account details (each view is written to the audit log as `payout.account.viewed`), transfers the money from the bank, selects the orders paid and records the transfer reference (UTR).
4. Recording marks those orders as paid out. An order can only be in one payout: if another admin recorded it first, the second attempt fails with `409 ORDERS_NOT_PAYABLE`. A creator without payout details cannot be paid (`409 NO_PAYOUT_ACCOUNT`).

The creator's **Earnings** page shows what is owed, what is still in progress, what has been paid and each payout with its reference.

Drafts are uploaded files (`uploads.md`), a link (Google Drive, Dropbox, WeTransfer…), or both. The live post link must be an `instagram.com` URL. Orders with an open dispute are left out of payouts until it is resolved.

## Website and admin portal

- Website: **Add to cart** on each service of a creator's page, `/cart` (summary, brief, booking payment), `/dashboard/orders` (both roles), `/dashboard/orders/{id}` with the next step for the signed-in side (including **Pay balance**), and `/dashboard/earnings` for creators. Visitors who click **Log in to book** come back to the creator's page after signing in.
- Admin portal: **Orders** (filters for status, late creators and failed or pending refunds), an order page with the timeline, payment, refund, a cancel action with the refund choice and a refund retry, **Payouts** (who is owed, record a payout, history), and **Commission** for the platform fee and booking amount.

## Postman

Run **Cart → Add a service to the cart** with a brand's token (sign in as a brand first; buyers and creators share the `accessToken` variable). It uses `listedServiceId`, saved by **Discovery → A listed creator's public profile** (run the creator search before it). **Checkout → Start paying for the whole cart** saves `checkoutId` and `razorpayOrderId`; with the mock provider, **Complete a checkout without paying (mock gateway only)** then creates the orders and saves `orderId`. Sign in as the creator to accept, then as the brand run **Pay the balance** (`POST /orders/{id}/pay`) and complete it with the same mock-pay request. Sign in as the creator again to deliver.

## Limits and follow-ups

- Rate limits: checkout and verify 30 per 15 minutes per IP; webhook 300 per minute. Limits are in memory per API process; move them to a shared store (for example MongoDB) when running more than one instance.
- Email and SMS print to the API console until a real provider is plugged in (`after-booking.md`).
- Payouts are manual bank transfers recorded in the portal. Automatic payouts (for example RazorpayX) can replace step 3 later.
