# Influenzaa API reference (v0.8.0)

> Generated from `api/src/openapi.yaml` by `npm run docs:api`. Do not edit by hand.

Base URL (local): `http://localhost:4000/api/v1`.

Influenzaa marketplace REST API.

**Authentication.** Creators and buyers sign in on the website with a one-time code (OTP).
Admins sign in on the admin portal with email and password. Both receive a short-lived
JWT access token in the response body (send it as `Authorization: Bearer <token>`) and a
rotating refresh token in an httpOnly cookie:

- website: cookie `inf_rt`, path `/api/v1/auth`
- admin portal: cookie `inf_admin_rt`, path `/api/v1/admin/auth`

Browsers must call refresh/logout/verify/login with `credentials: 'include'`.
Reusing a refresh token that was already rotated revokes the whole session.

**Errors** always have the shape `{ "error": { "code", "message", "details"? } }`.

## Postman

Import `postman/Influenzaa.postman_collection.json` and `postman/Influenzaa.local.postman_environment.json`, then select the **Influenzaa local** environment and set `adminPassword`.

- **Website user:** run *Auth → POST /auth/register* (or *POST /auth/login*), then *POST /auth/verify-otp*. Locally `OTP_DEV_ECHO=true` returns the code, which the collection stores as `otpCode`. The access token is saved as `accessToken`. For a new phone or email, *POST /auth/login* then *POST /auth/verify-otp* (purpose `login`) returns a sign-up pass, saved as `signupToken`; finish with *POST /auth/complete-signup*.
- **Admin:** run *Admin auth → POST /admin/auth/login*. The token is saved as `adminToken` and used by every `/admin` request.
- Requests that create or list things save ids (`nicheId`, `categoryId`, `serviceId`, `creatorUserId`, ...) for the requests that follow. Run *Catalog → GET /catalog* before updating a profile or adding a service, and *Admin creators → GET /admin/creators* or *Admin catalog → GET /admin/catalog* before the admin requests that need an id.
- **Discovery** needs no sign-in. *Discovery → GET /discovery/creators* saves the first result as `listedCreatorId` for *GET /discovery/creators/{id}*. A creator appears only once approved; see `docs/discovery.md`.
- **Booking (local):** sign in as a buyer, run *GET /discovery/creators/{id}* (saves `listedServiceId`), *POST /cart/items*, *POST /checkout* (saves `checkoutId`), then *POST /checkout/{id}/mock-pay* with the mock gateway (saves `orderId`). Sign in as the creator to accept, then as the buyer run *POST /orders/{id}/pay* and *POST /checkout/{id}/mock-pay* again to pay the balance; `accessToken` holds whoever signed in last. See `docs/orders-payments.md`.
- Postman keeps the refresh cookies, so the refresh and logout requests work after signing in.

## Endpoints

| Method | Path | Access | Summary |
| --- | --- | --- | --- |
| GET | [`/health`](#get-health) | Public | Get API dependency health |
| POST | [`/auth/register`](#post-authregister) | Public | Start sign-up and send a registration code |
| POST | [`/auth/login`](#post-authlogin) | Public | Send a login code (also starts sign-up for new details) |
| POST | [`/auth/verify-otp`](#post-authverify-otp) | Public | Verify a code and start a session, or start sign-up |
| POST | [`/auth/complete-signup`](#post-authcomplete-signup) | Public | Finish sign-up with a role and details |
| POST | [`/auth/refresh`](#post-authrefresh) | Public | Rotate the refresh cookie and get a new access token |
| POST | [`/auth/logout`](#post-authlogout) | Public | End the current session |
| GET | [`/auth/me`](#get-authme) | Signed-in creator or buyer | Get the signed-in user |
| POST | [`/admin/auth/login`](#post-adminauthlogin) | Public | Admin email + password login |
| POST | [`/admin/auth/refresh`](#post-adminauthrefresh) | Public | Rotate the admin refresh cookie |
| POST | [`/admin/auth/logout`](#post-adminauthlogout) | Public | End the admin session |
| GET | [`/admin/users`](#get-adminusers) | Admin | List users |
| GET | [`/instagram/connect`](#get-instagramconnect) | Creator | Start connecting an Instagram professional account |
| GET | [`/instagram/callback`](#get-instagramcallback) | Public | OAuth redirect target (browser only) |
| GET | [`/instagram/status`](#get-instagramstatus) | Creator | Connection, verification and recent data for the signed-in creator |
| POST | [`/instagram/sync`](#post-instagramsync) | Creator | Refresh Instagram data now |
| POST | [`/instagram/disconnect`](#post-instagramdisconnect) | Creator | Disconnect Instagram |
| POST | [`/instagram/meta/deauthorize`](#post-instagrammetadeauthorize) | Meta (signed request) | Meta deauthorize callback |
| POST | [`/instagram/meta/data-deletion`](#post-instagrammetadata-deletion) | Meta (signed request) | Meta data deletion request callback |
| GET | [`/instagram/data-deletion/{code}`](#get-instagramdata-deletioncode) | Public | Data deletion status |
| GET | [`/catalog`](#get-catalog) | Public | Active niches and service categories, plus languages and states |
| GET | [`/creators/me`](#get-creatorsme) | Creator | Own creator profile with completion checklist and public visibility |
| PUT | [`/creators/me`](#put-creatorsme) | Creator | Update profile fields (partial) |
| POST | [`/creators/me/submit`](#post-creatorsmesubmit) | Creator | Submit the profile for admin review |
| POST | [`/creators/me/manual-verification`](#post-creatorsmemanual-verification) | Creator | Ask for manual verification (fallback when Instagram cannot be connected) |
| GET | [`/creator-services/mine`](#get-creator-servicesmine) | Creator | Own active and paused services (archived ones are hidden) |
| POST | [`/creator-services`](#post-creator-services) | Creator | Add a service |
| PUT | [`/creator-services/{id}`](#put-creator-servicesid) | Creator | Update a service (partial) |
| DELETE | [`/creator-services/{id}`](#delete-creator-servicesid) | Creator | Archive a service |
| PATCH | [`/creator-services/{id}/status`](#patch-creator-servicesidstatus) | Creator | Pause or re-activate a service |
| GET | [`/discovery/creators`](#get-discoverycreators) | Public | Search listed creators |
| GET | [`/discovery/creators/{id}/reviews`](#get-discoverycreatorsidreviews) | Public | A listed creator's reviews |
| GET | [`/discovery/creators/{id}`](#get-discoverycreatorsid) | Public | A listed creator's public profile |
| GET | [`/discovery/creators/{id}/instagram`](#get-discoverycreatorsidinstagram) | Signed-in creator or buyer | A creator's Instagram username, once booked |
| GET | [`/discovery/filters`](#get-discoveryfilters) | Public | Cities that have listed creators |
| GET | [`/cart`](#get-cart) | Buyer | The brand's cart with live prices, availability and totals |
| POST | [`/cart/items`](#post-cartitems) | Buyer | Add a service to the cart |
| DELETE | [`/cart/items/{serviceId}`](#delete-cartitemsserviceid) | Buyer | Remove a service from the cart |
| POST | [`/checkout`](#post-checkout) | Buyer | Start paying for the whole cart |
| GET | [`/checkout/{id}`](#get-checkoutid) | Buyer | A checkout's status, with its orders once paid |
| POST | [`/checkout/{id}/verify`](#post-checkoutidverify) | Buyer | Confirm a payment after Razorpay Checkout succeeds |
| POST | [`/checkout/{id}/mock-pay`](#post-checkoutidmock-pay) | Buyer | Complete a checkout without paying (mock gateway only) |
| GET | [`/orders`](#get-orders) | Signed-in creator or buyer | The signed-in user's orders |
| GET | [`/orders/{id}`](#get-ordersid) | Signed-in creator or buyer | One order with brief, drafts, timeline and the actions available to you |
| POST | [`/orders/{id}/accept`](#post-ordersidaccept) | Creator | Accept an order (within 48 hours of booking) |
| POST | [`/orders/{id}/decline`](#post-ordersiddecline) | Creator | Decline an order, before or after accepting it |
| POST | [`/orders/{id}/drafts`](#post-ordersiddrafts) | Creator | Submit a draft for the brand to review |
| POST | [`/orders/{id}/uploads`](#post-ordersiduploads) | Creator | Start uploading a draft file |
| GET | [`/orders/{id}/drafts/{draftId}/files/{index}`](#get-ordersiddraftsdraftidfilesindex) | Brand or creator of the order | A 15-minute link to a draft file |
| GET | [`/uploads/local/{key}`](#get-uploadslocalkey) | Public | Development storage: serve a file |
| PUT | [`/uploads/local/{key}`](#put-uploadslocalkey) | Public | Development storage: receive an upload |
| GET | [`/orders/{id}/dispute`](#get-ordersiddispute) | Brand or creator of the order | The order's latest dispute |
| POST | [`/orders/{id}/dispute`](#post-ordersiddispute) | Brand or creator of the order | Open a dispute |
| POST | [`/orders/{id}/dispute/messages`](#post-ordersiddisputemessages) | Brand or creator of the order | Add to the open dispute |
| POST | [`/orders/{id}/review`](#post-ordersidreview) | Brand | Rate the creator |
| POST | [`/orders/{id}/live`](#post-ordersidlive) | Creator | Share the live Instagram post and complete the order |
| POST | [`/orders/{id}/pay`](#post-ordersidpay) | Buyer | Start paying the balance of an accepted order |
| POST | [`/orders/{id}/approve`](#post-ordersidapprove) | Buyer | Approve the latest draft |
| POST | [`/orders/{id}/request-revision`](#post-ordersidrequest-revision) | Buyer | Ask for changes to the latest draft |
| POST | [`/orders/{id}/cancel`](#post-ordersidcancel) | Buyer | Cancel an order (before paying the balance, or once the creator is late) |
| POST | [`/payments/razorpay/webhook`](#post-paymentsrazorpaywebhook) | Razorpay (signed webhook) | Razorpay webhook |
| GET | [`/admin/orders`](#get-adminorders) | Admin | All orders |
| GET | [`/admin/orders/{id}`](#get-adminordersid) | Admin | Order detail with contacts, payments and refund details |
| GET | [`/admin/orders/{id}/drafts/{draftId}/files/{index}`](#get-adminordersiddraftsdraftidfilesindex) | Admin | A 15-minute link to a draft file |
| POST | [`/admin/orders/{id}/cancel`](#post-adminordersidcancel) | Admin | Cancel an order and choose the refund |
| POST | [`/admin/orders/{id}/retry-refund`](#post-adminordersidretry-refund) | Admin | Retry refund parts that failed or never started |
| GET | [`/admin/settings`](#get-adminsettings) | Admin | Platform settings (platform fee, booking amount, receipt details) |
| PATCH | [`/admin/settings`](#patch-adminsettings) | Admin | Change the platform fee, booking amount or receipt details |
| GET | [`/payouts/account`](#get-payoutsaccount) | Creator | Where the creator is paid (masked) |
| PUT | [`/payouts/account`](#put-payoutsaccount) | Creator | Save bank account details for payouts |
| GET | [`/payouts/earnings`](#get-payoutsearnings) | Creator | The creator's earnings and payouts |
| GET | [`/admin/payouts/owed`](#get-adminpayoutsowed) | Admin | Creators owed money for completed orders, largest first |
| GET | [`/admin/payouts/owed/{creatorId}`](#get-adminpayoutsowedcreatorid) | Admin | What one creator is owed, with full payout details |
| GET | [`/admin/payouts`](#get-adminpayouts) | Admin | Payouts recorded so far |
| POST | [`/admin/payouts`](#post-adminpayouts) | Admin | Record a payout made to a creator |
| GET | [`/notifications`](#get-notifications) | Brand or creator | The signed-in user's notifications, newest first |
| GET | [`/notifications/unread-count`](#get-notificationsunread-count) | Brand or creator | Unread notifications (for the bell badge) |
| POST | [`/notifications/read-all`](#post-notificationsread-all) | Brand or creator | Mark every notification read |
| POST | [`/notifications/{id}/read`](#post-notificationsidread) | Brand or creator | Mark one notification read |
| GET | [`/receipts/{paymentId}`](#get-receiptspaymentid) | Brand | A receipt for one of the brand's payments |
| GET | [`/admin/disputes`](#get-admindisputes) | Admin | Disputes, open ones first (oldest first) |
| GET | [`/admin/disputes/{id}`](#get-admindisputesid) | Admin | A dispute with the order and both sides' contact details |
| POST | [`/admin/disputes/{id}/messages`](#post-admindisputesidmessages) | Admin | Reply on a dispute (both sides see it, as Influenzaa support) |
| POST | [`/admin/disputes/{id}/resolve`](#post-admindisputesidresolve) | Admin | Resolve a dispute |
| POST | [`/campaigns`](#post-campaigns) | Buyer | Post a requirement (brand) |
| GET | [`/campaigns/mine`](#get-campaignsmine) | Buyer | The brand's posts, newest first |
| GET | [`/campaigns/mine/{id}`](#get-campaignsmineid) | Buyer | One of the brand's posts with its applications |
| PUT | [`/campaigns/mine/{id}`](#put-campaignsmineid) | Buyer | Edit a post waiting for review or not approved |
| POST | [`/campaigns/mine/{id}/close`](#post-campaignsmineidclose) | Buyer | Close a post (no more applications or hires) |
| PATCH | [`/campaigns/applications/{id}`](#patch-campaignsapplicationsid) | Buyer | Shortlist or pass on an application (brand) |
| POST | [`/campaigns/applications/{id}/hire`](#post-campaignsapplicationsidhire) | Buyer | Hire a creator (starts the booking payment) |
| GET | [`/campaigns/open`](#get-campaignsopen) | Creator | Open brand posts (listed creators) |
| GET | [`/campaigns/open/{id}`](#get-campaignsopenid) | Creator | One brand post (open, or one the creator applied to) |
| POST | [`/campaigns/open/{id}/applications`](#post-campaignsopenidapplications) | Creator | Apply to a post with a quote and pitch |
| GET | [`/campaigns/my-applications`](#get-campaignsmy-applications) | Creator | The creator's applications, latest first |
| PUT | [`/campaigns/my-applications/{id}`](#put-campaignsmy-applicationsid) | Creator | Change a quote or pitch (before the brand acts on it) |
| POST | [`/campaigns/my-applications/{id}/withdraw`](#post-campaignsmy-applicationsidwithdraw) | Creator | Withdraw an application (before being hired) |
| GET | [`/admin/campaigns`](#get-admincampaigns) | Admin | Brand posts (waiting for review are oldest first) |
| GET | [`/admin/campaigns/{id}`](#get-admincampaignsid) | Admin | One post with every application (creator price and listed price) |
| POST | [`/admin/campaigns/{id}/review`](#post-admincampaignsidreview) | Admin | Approve or reject a post waiting for review |
| POST | [`/admin/campaigns/{id}/close`](#post-admincampaignsidclose) | Admin | Close (remove) a post |
| GET | [`/feed`](#get-feed) | Signed-in creator or buyer | One page of the signed-in person's feed |
| GET | [`/feed/rail`](#get-feedrail) | Signed-in creator or buyer | Followed accounts with new content, and suggestions |
| GET | [`/follows/followers`](#get-followsfollowers) | Signed-in creator or buyer | The signed-in person's followers, latest first |
| GET | [`/follows/following`](#get-followsfollowing) | Signed-in creator or buyer | Accounts the signed-in person follows, latest first |
| GET | [`/follows/{userId}`](#get-followsuserid) | Signed-in creator or buyer | Whether you follow an account, and its counts |
| PUT | [`/follows/{userId}`](#put-followsuserid) | Signed-in creator or buyer | Follow an account |
| DELETE | [`/follows/{userId}`](#delete-followsuserid) | Signed-in creator or buyer | Unfollow an account |
| GET | [`/engagement/{type}/{id}`](#get-engagementtypeid) | Signed-in creator or buyer | Likes and comments on a creator or campaign post |
| PUT | [`/engagement/{type}/{id}/like`](#put-engagementtypeidlike) | Signed-in creator or buyer | Like (safe to repeat) |
| DELETE | [`/engagement/{type}/{id}/like`](#delete-engagementtypeidlike) | Signed-in creator or buyer | Undo a like |
| PUT | [`/engagement/{type}/{id}/save`](#put-engagementtypeidsave) | Signed-in creator or buyer | Save (safe to repeat) |
| DELETE | [`/engagement/{type}/{id}/save`](#delete-engagementtypeidsave) | Signed-in creator or buyer | Undo a save |
| GET | [`/engagement/{type}/{id}/comments`](#get-engagementtypeidcomments) | Signed-in creator or buyer | Comments, newest first |
| POST | [`/engagement/{type}/{id}/comments`](#post-engagementtypeidcomments) | Signed-in creator or buyer | Write a comment |
| DELETE | [`/engagement/comments/{id}`](#delete-engagementcommentsid) | Signed-in creator or buyer | Delete a comment |
| POST | [`/engagement/comments/{id}/report`](#post-engagementcommentsidreport) | Signed-in creator or buyer | Report a comment to our team |
| GET | [`/brands/me`](#get-brandsme) | Buyer | The brand's own profile |
| PUT | [`/brands/me`](#put-brandsme) | Buyer | Save the brand profile |
| GET | [`/brands/{id}`](#get-brandsid) | Public | A brand's public page |
| POST | [`/uploads/images`](#post-uploadsimages) | Buyer or creator | Start uploading a logo, campaign cover or creator photo |
| GET | [`/admin/comments`](#get-admincomments) | Admin | Comments, most reported or newest first |
| PATCH | [`/admin/comments/{id}`](#patch-admincommentsid) | Admin | Hide or keep a comment |
| GET | [`/contact`](#get-contact) | Public | Business contact details and message topics |
| POST | [`/contact`](#post-contact) | Public | Send a message to the team |
| GET | [`/admin/contact-messages`](#get-admincontact-messages) | Admin | Contact messages, newest first |
| PATCH | [`/admin/contact-messages/{id}`](#patch-admincontact-messagesid) | Admin | Mark a message resolved, or reopen it |
| GET | [`/admin/reviews`](#get-adminreviews) | Admin | Reviews, newest first |
| PATCH | [`/admin/reviews/{id}`](#patch-adminreviewsid) | Admin | Hide or restore a review |
| GET | [`/admin/reports/summary`](#get-adminreportssummary) | Admin | Money and orders in a date range |
| GET | [`/admin/reports/orders.csv`](#get-adminreportsorderscsv) | Admin | Orders placed in a date range, as CSV |
| GET | [`/admin/reports/receipts/{paymentId}`](#get-adminreportsreceiptspaymentid) | Admin | Any payment's receipt |
| GET | [`/admin/creators`](#get-admincreators) | Admin | Creators with verification, profile review and Instagram status |
| GET | [`/admin/creators/{id}`](#get-admincreatorsid) | Admin | Creator detail (profile, niches, services, completion, visibility, Instagram data, recent posts, history) |
| PATCH | [`/admin/creators/{id}/verification`](#patch-admincreatorsidverification) | Admin | Approve or reject a creator's verification |
| PATCH | [`/admin/creators/{id}/status`](#patch-admincreatorsidstatus) | Admin | Moderate the creator profile |
| GET | [`/admin/catalog`](#get-admincatalog) | Admin | All niches and service categories, including inactive ones |
| POST | [`/admin/catalog/niches`](#post-admincatalogniches) | Admin | Add a niche |
| PATCH | [`/admin/catalog/niches/{id}`](#patch-admincatalognichesid) | Admin | Rename, reorder or (de)activate a niche |
| POST | [`/admin/catalog/service-categories`](#post-admincatalogservice-categories) | Admin | Add a service category with price limits in paise |
| PATCH | [`/admin/catalog/service-categories/{id}`](#patch-admincatalogservice-categoriesid) | Admin | Update a service category (existing services keep their price until edited) |

## Health

### GET /health

**Get API dependency health** · Access: Public

`services.jobs` is `running` when the worker finished the 5-minute orders sweep within the
last 15 minutes, `stopped` otherwise. A stopped worker reports `degraded` with 200, because
the API itself still works; only a MongoDB outage returns 503.

| Status | Meaning |
| --- | --- |
| 200 | MongoDB is connected (`status` is `degraded` if the worker is not running) |
| 503 | MongoDB is unavailable |

## Auth

Creator and buyer authentication (website)

### POST /auth/register

**Start sign-up and send a registration code** · Access: Public

Creators and buyers sign up with either a mobile number or an email (exactly one).
The account stays `pending` until the code is verified.
Retrying an unverified sign-up updates its name/role and sends a new code.
Rate limited: 10 requests / 15 min per IP; 60 s between codes; 5 codes / hour per identifier.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `role` | `creator` \| `buyer` | yes |  |
| `name` | string | yes | min length 2, max length 80 |
| `phone` | string | no | 10-digit Indian mobile or E.164 |
| `email` | string | no | email |

```json
{
  "role": "creator",
  "name": "Test Creator",
  "email": "creator@example.com"
}
```

| Status | Meaning |
| --- | --- |
| 201 | Code sent |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `ACCOUNT_EXISTS` - an active account already uses this phone/email |
| 429 | `OTP_RESEND_TOO_SOON` (details.retryAfterSeconds), `OTP_SEND_LIMIT` or `RATE_LIMITED` |

### POST /auth/login

**Send a login code (also starts sign-up for new details)** · Access: Public

The website's single entry point. Sends a code to the phone or email whether or not an
account exists, with the same response, so it does not reveal which details are registered.
Verifying a code for details with no account returns a sign-up pass (see `/auth/verify-otp`).
Admin accounts sign in through the admin portal and get no code. Suspended accounts get
`ACCOUNT_SUSPENDED`.

Request body (JSON):
Exactly one of phone or email

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `phone` | string | no |  |
| `email` | string | no | email |

```json
{
  "email": "creator@example.com"
}
```

| Status | Meaning |
| --- | --- |
| 200 | Code sent |
| 400 | `VALIDATION_ERROR` with per-field details |
| 403 | `ACCOUNT_SUSPENDED` |
| 429 | `OTP_RESEND_TOO_SOON`, `OTP_SEND_LIMIT` or `RATE_LIMITED` |

### POST /auth/verify-otp

**Verify a code and start a session, or start sign-up** · Access: Public

For an existing account: starts a session and sets the `inf_rt` refresh cookie.
For a login code sent to details with no account: returns `{ signup }` with a sign-up pass
and no session. Ask for a role and details, then call `/auth/complete-signup`.
A code is valid for 5 minutes and 5 attempts, and can be used once.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `phone` | string | no |  |
| `email` | string | no | email |
| `purpose` | `register` \| `login` | yes |  |
| `code` | string | yes | pattern `^\d{6}$` |

```json
{
  "email": "creator@example.com",
  "purpose": "register",
  "code": "<otpCode>"
}
```

| Status | Meaning |
| --- | --- |
| 200 | Signed in (`user`, `accessToken`), or new details verified (`signup`) |
| 400 | `VALIDATION_ERROR`, `OTP_INVALID` (details.attemptsRemaining) or `OTP_EXPIRED` |
| 403 | `ACCOUNT_SUSPENDED` |
| 429 | `OTP_TOO_MANY_ATTEMPTS` or `RATE_LIMITED` |

### POST /auth/complete-signup

**Finish sign-up with a role and details** · Access: Public

Creates the account for the phone or email verified in `/auth/verify-otp`, starts a session
and sets the `inf_rt` refresh cookie. The sign-up pass lasts 30 minutes.

A creator must also send `gender`, `address`, `city` and `district`, and `email` when they verified a
phone number. Then upload the profile photo with the new session: POST /uploads/images
(`creator_photo`), PUT the file, and send `photoUploadId` in PUT /creators/me.
`email` is a contact address: it is not verified and cannot be used to sign in.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `signupToken` | string | yes | `signup.signupToken` from `/auth/verify-otp` |
| `role` | `creator` \| `buyer` | yes | `buyer` is a brand |
| `name` | string | yes | Full name, or business name for a brand |
| `email` | string | no | Creators who verified a phone number; email |
| `gender` | `female` \| `male` \| `other` \| `prefer_not_to_say` | no | Creators |
| `address` | string | no | Creators. Private; min length 5, max length 300 |
| `city` | string | no | Creators; max length 60 |
| `district` | string | no | Creators. Private; max length 60 |

```json
{
  "signupToken": "<signupToken>",
  "role": "creator",
  "name": "Test Creator",
  "email": "creator@example.com",
  "gender": "female",
  "address": "12 Hill Road, Bandra West",
  "city": "Mumbai",
  "district": "Mumbai Suburban"
}
```

| Status | Meaning |
| --- | --- |
| 201 | Account created and signed in |
| 400 | `VALIDATION_ERROR` with per-field details |
| 401 | `SIGNUP_SESSION_INVALID`: the pass is missing, invalid or expired; start again from `/auth/login` |
| 409 | `ACCOUNT_EXISTS` |
| 429 | `RATE_LIMITED` |

### POST /auth/refresh

**Rotate the refresh cookie and get a new access token** · Access: Public

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `inf_rt` | cookie | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | New access token (and a new refresh cookie) |
| 401 | `REFRESH_MISSING`, `REFRESH_INVALID`, `REFRESH_EXPIRED`, `REFRESH_REVOKED`, `REFRESH_REUSED` or `ACCOUNT_INACTIVE`. The cookie is cleared. |

### POST /auth/logout

**End the current session** · Access: Public

Revokes the refresh token family and clears the cookie. No access token needed.

| Status | Meaning |
| --- | --- |
| 204 | Signed out |

### GET /auth/me

**Get the signed-in user** · Access: Signed-in creator or buyer

| Status | Meaning |
| --- | --- |
| 200 | Current user |
| 401 | `UNAUTHORIZED`, `TOKEN_INVALID` or `ACCOUNT_INACTIVE` |

## Admin auth

### POST /admin/auth/login

**Admin email + password login** · Access: Public

Sets the `inf_admin_rt` cookie. Rate limited to 10 attempts / 15 min per IP. All attempts are audit-logged.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `email` | string | yes | email |
| `password` | string | yes |  |

```json
{
  "email": "creator@example.com",
  "password": "<adminPassword>"
}
```

| Status | Meaning |
| --- | --- |
| 200 | Signed in |
| 401 | `INVALID_CREDENTIALS` |
| 429 | `RATE_LIMITED` |

### POST /admin/auth/refresh

**Rotate the admin refresh cookie** · Access: Public

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `inf_admin_rt` | cookie | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | New access token |
| 401 | Session invalid, expired, revoked or reused |

### POST /admin/auth/logout

**End the admin session** · Access: Public

| Status | Meaning |
| --- | --- |
| 204 | Signed out |

## Admin users

### GET /admin/users

**List users** · Access: Admin

Requires an admin access token issued by `/admin/auth/login`.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `role` | query | `creator` \| `buyer` \| `admin` | no |  |
| `status` | query | `pending` \| `active` \| `suspended` | no |  |
| `q` | query | string | no | Search name; max length 100 |
| `page` | query | integer | no | min 1, default `1` |
| `limit` | query | integer | no | min 1, max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | Page of users, newest first |
| 400 | `VALIDATION_ERROR` with per-field details |
| 401 | `UNAUTHORIZED`, `TOKEN_INVALID` or `ACCOUNT_INACTIVE` |
| 403 | `FORBIDDEN` - not an admin token |

## Instagram

Creator Instagram connection (Instagram API with Instagram Login)

### GET /instagram/connect

**Start connecting an Instagram professional account** · Access: Creator

Creator only. Returns Instagram's authorize URL (single-use state, valid 10 minutes) and sets an
httpOnly `inf_ig_nonce` cookie scoped to the callback path. Call with `credentials: 'include'`,
then send the browser to `authorizeUrl`.

| Status | Meaning |
| --- | --- |
| 200 | Authorize URL |
| 403 | Not a creator |

### GET /instagram/callback

**OAuth redirect target (browser only)** · Access: Public

Validates the state and browser nonce, exchanges the code for a 60-day token (stored encrypted),
fetches the profile and recent media, then redirects to
`WEBSITE_URL/dashboard/instagram?result=connected` or `?result=error&reason=<reason>`.
Reasons: `invalid_state`, `expired_state`, `access_denied`, `not_creator`, `not_professional`,
`account_in_use`, `code_exchange_failed`, `instagram_unavailable`.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `code` | query | string | no |  |
| `state` | query | string | yes |  |

| Status | Meaning |
| --- | --- |
| 302 | Redirect to the website |

### GET /instagram/status

**Connection, verification and recent data for the signed-in creator** · Access: Creator

| Status | Meaning |
| --- | --- |
| 200 | Status. Tokens are never returned. |

### POST /instagram/sync

**Refresh Instagram data now** · Access: Creator

Syncs right away, once every 5 minutes. `queued` is always `false` (kept for older clients).

| Status | Meaning |
| --- | --- |
| 202 | Started (`queued: true`) or completed (`queued: false`) |
| 409 | `INSTAGRAM_NOT_CONNECTED` |
| 429 | `SYNC_TOO_SOON` (details.retryAfterSeconds) |
| 502 | `INSTAGRAM_UNAVAILABLE` |

### POST /instagram/disconnect

**Disconnect Instagram** · Access: Creator

Deletes the stored token and copies of recent posts, and unlinks the account.

| Status | Meaning |
| --- | --- |
| 204 | Disconnected |
| 409 | `INSTAGRAM_NOT_CONNECTED` |

### POST /instagram/meta/deauthorize

**Meta deauthorize callback** · Access: Meta (signed request)

Called by Meta when a creator removes the app. Verifies `signed_request` with the app secret and flags the connection as revoked.

Request body (form): `signed_request`

| Status | Meaning |
| --- | --- |
| 200 | Acknowledged |
| 400 | `INVALID_SIGNED_REQUEST` |

### POST /instagram/meta/data-deletion

**Meta data deletion request callback** · Access: Meta (signed request)

Deletes all Instagram data held for the account and returns Meta's required `{ url, confirmation_code }`.

Request body (form): `signed_request`

| Status | Meaning |
| --- | --- |
| 200 | Deletion completed |
| 400 | `INVALID_SIGNED_REQUEST` |

### GET /instagram/data-deletion/{code}

**Data deletion status** · Access: Public

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `code` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ confirmationCode, status: completed \| no_data, completedAt }` |
| 404 | Unknown code |

## Catalog

Niches, service categories, languages and states

### GET /catalog

**Active niches and service categories, plus languages and states** · Access: Public

| Status | Meaning |
| --- | --- |
| 200 | `{ niches, serviceCategories, languages, states }`; categories include `minPricePaise`, `maxPricePaise` and `requiresPosting` |

## Creators

### GET /creators/me

**Own creator profile with completion checklist and public visibility** · Access: Creator

| Status | Meaning |
| --- | --- |
| 200 | `{ profile (with name, email, emailVerified and photoUrl), niches, activeServices, completion: { items, percent, ready }, visibility: { public, reasons } }` |

### PUT /creators/me

**Update profile fields (partial)** · Access: Creator

Unknown fields are rejected. The city is title-cased, duplicate niches and languages are removed. Editing an approved profile keeps it approved and sets `review.changedSinceApproval` for admins.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `bio` | string | no | At least 50 characters are needed to submit; max length 1000 |
| `nicheIds` | string[] | no | Active niche ids; max 3 items |
| `city` | string | no | max length 60 |
| `state` | string | no | One of `states` from GET /catalog |
| `languages` | string[] | no | From `languages` in GET /catalog; max 5 items |
| `gender` | `female` \| `male` \| `other` \| `prefer_not_to_say` | no | Private |
| `address` | string | no | Private; min length 5, max length 300 |
| `district` | string | no | Private; max length 60 |
| `email` | string | no | Private contact email, for creators who sign in with a phone number; email |
| `photoUploadId` | string | no | From POST /uploads/images (`creator_photo`); null removes the photo. Brands see it instead of the Instagram picture |

```json
{
  "bio": "I create honest fashion and travel Reels for young Indian audiences, mostly in Hindi and English.",
  "nicheIds": [
    "<id>"
  ],
  "city": "Mumbai",
  "state": "Maharashtra",
  "languages": [
    "Hindi",
    "English"
  ],
  "gender": "female",
  "address": "12 Hill Road, Bandra West",
  "district": "Mumbai Suburban"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ profile (with name, email, emailVerified and photoUrl), niches, activeServices, completion: { items, percent, ready }, visibility: { public, reasons } }` |
| 400 | `VALIDATION_ERROR` with per-field details |

### POST /creators/me/submit

**Submit the profile for admin review** · Access: Creator

Needs every checklist item: registration details (photo, email, gender, address and district), bio (50+ characters), a niche, city and state, a language, an active service and Instagram verification pending or approved. Allowed from draft, changes_requested and rejected.

| Status | Meaning |
| --- | --- |
| 200 | `{ profile (with name, email, emailVerified and photoUrl), niches, activeServices, completion: { items, percent, ready }, visibility: { public, reasons } }` |
| 400 | `PROFILE_INCOMPLETE`; `details` lists the missing checklist items |
| 403 | `PROFILE_SUSPENDED` |
| 409 | `ALREADY_SUBMITTED` or `ALREADY_APPROVED` |

### POST /creators/me/manual-verification

**Ask for manual verification (fallback when Instagram cannot be connected)** · Access: Creator

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `instagramHandle` | string | yes | @handle, handle or instagram.com profile URL |
| `followersClaimed` | integer | no |  |
| `note` | string | no | max length 500 |

```json
{
  "instagramHandle": "@your.handle",
  "followersClaimed": 12000,
  "note": "Insights screenshots available on request"
}
```

| Status | Meaning |
| --- | --- |
| 201 | Submitted; verification becomes pending |
| 409 | `INSTAGRAM_ALREADY_CONNECTED` or `ALREADY_VERIFIED` |

## Creator services

A creator's own service menu. Prices are integer paise.

### GET /creator-services/mine

**Own active and paused services (archived ones are hidden)** · Access: Creator

| Status | Meaning |
| --- | --- |
| 200 | `{ data: CreatorService[], limit }` |

### POST /creator-services

**Add a service** · Access: Creator

The price must be inside the platform limits (₹100 to ₹10,00,000) and the category's limits. Up to 20 services.

Request body (JSON):
All fields are required when creating; any subset when updating.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `categoryId` | string | no |  |
| `title` | string | no | min length 3, max length 80 |
| `description` | string | no | max length 1000 |
| `pricePaise` | integer | no | Whole paise (₹2,500 = 250000); min 10000, max 100000000 |
| `deliveryDays` | integer | no | min 1, max 60 |
| `revisionsIncluded` | integer | no | min 0, max 5, default `1` |

```json
{
  "categoryId": "<id>",
  "title": "30-second product Reel",
  "description": "One Reel with voiceover, posted on my profile, with 30 days of usage rights.",
  "pricePaise": 250000,
  "deliveryDays": 5,
  "revisionsIncluded": 1
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ service }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `SERVICE_LIMIT_REACHED` |

### PUT /creator-services/{id}

**Update a service (partial)** · Access: Creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):
All fields are required when creating; any subset when updating.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `categoryId` | string | no |  |
| `title` | string | no | min length 3, max length 80 |
| `description` | string | no | max length 1000 |
| `pricePaise` | integer | no | Whole paise (₹2,500 = 250000); min 10000, max 100000000 |
| `deliveryDays` | integer | no | min 1, max 60 |
| `revisionsIncluded` | integer | no | min 0, max 5, default `1` |

```json
{
  "pricePaise": 300000,
  "deliveryDays": 7
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ service }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 404 | Not found |

### DELETE /creator-services/{id}

**Archive a service** · Access: Creator

The record is kept for order history and cannot be restored.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 204 | Archived |
| 404 | Not found |

### PATCH /creator-services/{id}/status

**Pause or re-activate a service** · Access: Creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `status` | `active` \| `paused` | yes |  |

```json
{
  "status": "paused"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ service }` |
| 400 | `VALIDATION_ERROR` with per-field details |

## Discovery

Public creator search and profiles for buyers. No sign-in needed.

### GET /discovery/creators

**Search listed creators** · Access: Public

Public; no sign-in needed. Only listed creators are returned: active account, approved Instagram verification, approved profile and at least one active service. Creators verified through Instagram login also need a working connection (not revoked, expired or disconnected). Prices are listed prices: the creator's price with the platform fee included (the fee is never shown on its own). Category and price filters apply to the same service, price filters use listed prices, and `startingPricePaise` is the lowest listed price among the services that match them. Empty parameters are ignored. Unknown niche or category slugs return no creators. Responses may be cached for 30 seconds.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `q` | query | string | no | Creator name, city or niche name. Instagram usernames are not searched; max length 60 |
| `niche` | query | string | no | Niche slug from GET /catalog |
| `category` | query | string | no | Service category slug from GET /catalog |
| `city` | query | string | no | Whole city name, any case (see GET /discovery/filters) |
| `state` | query | string | no | One of `states` from GET /catalog |
| `language` | query | string | no | One of `languages` from GET /catalog |
| `minPricePaise` | query | integer | no | Lowest listed price (fee included); min 0 |
| `maxPricePaise` | query | integer | no | Highest listed price (fee included); min 0 |
| `minFollowers` | query | integer | no | min 0 |
| `maxFollowers` | query | integer | no | min 0 |
| `sort` | query | `followers` \| `engagement` \| `rating` \| `price_asc` \| `price_desc` \| `newest` | no | `engagement` puts creators without synced engagement (manually verified) last; `rating` puts creators without reviews last; default `"followers"` |
| `page` | query | integer | no | min 1, max 500, default `1` |
| `limit` | query | integer | no | min 1, max 48, default `24` |

| Status | Meaning |
| --- | --- |
| 200 | One page of creator cards |
| 400 | `VALIDATION_ERROR` with per-field details |
| 429 | `RATE_LIMITED` (600 requests a minute per IP) |

### GET /discovery/creators/{id}/reviews

**A listed creator's reviews** · Access: Public

Public. Visible reviews, newest first, with the rating breakdown. Brands are shown by first name and initial.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `10` |

| Status | Meaning |
| --- | --- |
| 200 | `{ rating: { average?, count }, breakdown: { 5, 4, 3, 2, 1 }, data: [{ id, rating, comment, serviceTitle, brand, createdAt }], pagination }` |
| 404 | Not found or not listed |

### GET /discovery/creators/{id}

**A listed creator's public profile** · Access: Public

Public. Returns the profile, Instagram numbers, active services (cheapest first) and up to 9 recent posts (creators connected through Instagram only). The Instagram username, links to the account and contact details are never included, and are masked with `•••` in the bio, services and captions. Responses may be cached for 60 seconds.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Creator id (`id` from the search results) |

| Status | Meaning |
| --- | --- |
| 200 | `{ creator, services, recentMedia }` |
| 404 | `NOT_FOUND`: unknown id, or the creator is not listed |

### GET /discovery/creators/{id}/instagram

**A creator's Instagram username, once booked** · Access: Signed-in creator or buyer

Unlocked for a brand that has paid a booking amount to this creator (an order that is not cancelled), and for the creator themselves. Everyone else gets `unlocked: false` and nothing more. Phone and email are never returned.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Creator id (`id` from the search results) |

| Status | Meaning |
| --- | --- |
| 200 | `{ instagram: { unlocked, username?, profileUrl? } }` |
| 404 | `NOT_FOUND`: not a valid id |

### GET /discovery/filters

**Cities that have listed creators** · Access: Public

Public. Up to 200 cities, most creators first. Niches, categories, languages and states come from GET /catalog. Responses may be cached for 5 minutes.

| Status | Meaning |
| --- | --- |
| 200 | `{ cities }` |

## Cart

A brand's cart. Prices are integer paise and already include the platform fee, which brands never see on its own.

### GET /cart

**The brand's cart with live prices, availability and totals** · Access: Buyer

`totalPaise` covers only items that can be bought. Each item has `available` and, if not, `unavailableReason` (service paused or removed, creator no longer listed). Each item's `pricePaise` is its listed price: the platform fee is included and never returned on its own. `payNowPaise` is the booking amounts charged at checkout (`bookingAmountPaise` per service, or the whole total if less); `payLaterPaise` is paid order by order after each creator accepts.

| Status | Meaning |
| --- | --- |
| 200 | `{ items: [{ serviceId, title, category, pricePaise (listed, fee included), bookingPaise, deliveryDays, revisionsIncluded, creator, available, unavailableReason? }], bookingAmountPaise, totalPaise, payNowPaise, payLaterPaise, maxItems }` |
| 403 | Only brand (buyer) accounts have a cart |

### POST /cart/items

**Add a service to the cart** · Access: Buyer

Adding a service that is already in the cart does nothing. Up to 10 services.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `serviceId` | string | yes | A service id from GET /discovery/creators/{id} |

```json
{
  "serviceId": "<id>"
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ items: [{ serviceId, title, category, pricePaise (listed, fee included), bookingPaise, deliveryDays, revisionsIncluded, creator, available, unavailableReason? }], bookingAmountPaise, totalPaise, payNowPaise, payLaterPaise, maxItems }` |
| 404 | `NOT_FOUND`: unknown or paused service |
| 409 | `CREATOR_UNAVAILABLE` (creator not listed) or `CART_FULL` |

### DELETE /cart/items/{serviceId}

**Remove a service from the cart** · Access: Buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `serviceId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ items: [{ serviceId, title, category, pricePaise (listed, fee included), bookingPaise, deliveryDays, revisionsIncluded, creator, available, unavailableReason? }], bookingAmountPaise, totalPaise, payNowPaise, payLaterPaise, maxItems }` |

## Checkout

Razorpay payments. A booking payment (one booking amount per service in the cart) creates the orders; a balance payment (POST /orders/{id}/pay) pays the rest of one order after the creator accepts

### POST /checkout

**Start paying for the whole cart** · Access: Buyer

Copies every cart item (price, fee, booking amount, delivery time, revisions) into a booking payment and creates a Razorpay order for the booking amounts (`payNowPaise` of the cart), not the full total. Open Razorpay Checkout with `gateway.keyId` and `gateway.orderId`, then send its result to POST /checkout/{id}/verify. The brief is copied to every order. Nothing is charged until the payment is confirmed with Razorpay.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `brief` | object | yes |  |

```json
{
  "brief": {
    "requirements": "A 30-second Reel showing our new monsoon jacket outdoors. Mention the 20% launch offer.",
    "links": [
      "https://example.com/monsoon-jacket"
    ]
  }
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ payment: { id, kind: booking, status, amountPaise, ... }, gateway: { provider, keyId, orderId, amountPaise, currency }, prefill: { name, email, contact } }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `CART_EMPTY` or `CART_HAS_UNAVAILABLE_ITEMS` (details list the services) |
| 429 | `RATE_LIMITED` (30 checkout requests per 15 minutes) |
| 502 | `PAYMENT_GATEWAY_UNAVAILABLE` |

### GET /checkout/{id}

**A checkout's status, with its orders once paid** · Access: Buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | `payment.id` from POST /checkout or POST /orders/{id}/pay |

| Status | Meaning |
| --- | --- |
| 200 | `{ payment: { id, kind: booking \| balance, orderId?, status: created \| paid \| failed, amountPaise, ... }, orders }` |
| 404 | Not your checkout |

### POST /checkout/{id}/verify

**Confirm a payment after Razorpay Checkout succeeds** · Access: Buyer

Works for booking and balance payments. Checks the Razorpay signature, then fetches the payment from Razorpay and checks its order and amount (captures it if it is only authorized). A booking payment then creates one order per service and empties the cart; a balance payment starts the work on its order (status `in_progress`, delivery clock starts). A balance that arrives after its order was cancelled is refunded in full. Safe to call again; the Razorpay webhook does the same if the browser never returns.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `razorpayOrderId` | string | yes | `razorpay_order_id` from Checkout |
| `razorpayPaymentId` | string | yes | `razorpay_payment_id` from Checkout |
| `razorpaySignature` | string | yes | `razorpay_signature` from Checkout |

```json
{
  "razorpayOrderId": "<id>",
  "razorpayPaymentId": "pay_XXXXXXXXXXXXXX",
  "razorpaySignature": "<from Razorpay Checkout>"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ payment, orders }` |
| 400 | `PAYMENT_SIGNATURE_INVALID` or `PAYMENT_MISMATCH` (wrong order or amount) |
| 402 | `PAYMENT_NOT_COMPLETED` |
| 404 | Not your checkout |
| 502 | `PAYMENT_GATEWAY_UNAVAILABLE` (the webhook will finish the job if the customer was charged) |

### POST /checkout/{id}/mock-pay

**Complete a checkout without paying (mock gateway only)** · Access: Buyer

Development only (`PAYMENT_PROVIDER=mock`). Returns 404 when Razorpay is configured.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ payment, orders }` |
| 404 | Not the mock gateway |

## Orders

Order flow for brands and creators (accept, drafts, revisions, approval, live post, cancellation)

### GET /orders

**The signed-in user's orders** · Access: Signed-in creator or buyer

Brands see the orders they placed; creators see the orders they received. `counts` gives the number in each status.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `status` | query | `active` \| `completed` \| `cancelled` \| `awaiting_acceptance` \| `awaiting_payment` \| `in_progress` \| `draft_submitted` \| `revision_requested` \| `approved` | no | A status, or a group: `active` (still in progress), `completed`, `cancelled` |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data, counts, pagination }`. Brands see `pricePaise` (equal to `totalPaise`: the fee is included and never shown), `totalPaise`, `bookingPaise`, `balancePaise` and `paidPaise`; creators see `earningsPaise` and, once completed, `payoutStatus` (pending \| paid). |

### GET /orders/{id}

**One order with brief, drafts, timeline and the actions available to you** · Access: Signed-in creator or buyer

`actions` lists what the caller can do now (accept, decline, pay_balance, submit_draft, submit_live_link, approve, request_revision, cancel). `late` is true once the creator misses the delivery or posting date. `payBy` is the deadline to pay the balance while the status is `awaiting_payment`. Brands see the refund; creators do not. Contact details are never included.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 404 | Not an order you take part in |

### POST /orders/{id}/accept

**Accept an order (within 48 hours of booking)** · Access: Creator

Moves the order to `awaiting_payment`: the brand has 48 hours (`payBy`) to pay the balance, after which the delivery clock starts. If the booking already covered the total, the order goes straight to `in_progress`.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 409 | `INVALID_ORDER_STATE` (already accepted, or the 48 hours have passed) |

### POST /orders/{id}/decline

**Decline an order, before or after accepting it** · Access: Creator

Allowed until the first draft. Before the brand has paid the balance, everything paid (the booking amount) is refunded. After, everything paid is refunded except the platform fee.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `note` | string | no | max length 1000 |

```json
{
  "note": "Fully booked this month"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 409 | `INVALID_ORDER_STATE` |

### POST /orders/{id}/drafts

**Submit a draft for the brand to review** · Access: Creator

Uploaded files (`uploadIds` from POST /orders/{id}/uploads, after the upload finished), a link (Google Drive, Dropbox, WeTransfer...), or both. The brand has 72 hours to review it, after which it is approved automatically.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):
Send `url`, `uploadIds` or both

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `url` | string | no | https only |
| `uploadIds` | string[] | no | max 5 items |
| `note` | string | no | max length 1000 |

```json
{
  "uploadIds": [
    "<id>"
  ],
  "url": "https://drive.google.com/file/d/your-draft",
  "note": "First cut, 32 seconds"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 400 | `VALIDATION_ERROR`, `UPLOAD_NOT_FOUND` (unknown or already used), `UPLOAD_INCOMPLETE` (still uploading) or `TOO_MANY_FILES` |
| 409 | `INVALID_ORDER_STATE` (balance not paid yet, a draft is already waiting, or a dispute is open) |

### POST /orders/{id}/live

**Share the live Instagram post and complete the order** · Access: Creator

After the brand approves the draft. Only for services posted on Instagram (`service.requiresPosting`).

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `url` | string | yes | A post on https://www.instagram.com/ |

```json
{
  "url": "https://www.instagram.com/reel/XXXXXXXXXXX/"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `INVALID_ORDER_STATE` |

### POST /orders/{id}/pay

**Start paying the balance of an accepted order** · Access: Buyer

For orders in `awaiting_payment`, before `payBy`. Creates (or returns the open) Razorpay order for `balancePaise`; open Razorpay Checkout with it, then confirm with POST /checkout/{payment.id}/verify (or /mock-pay with the mock gateway). Unpaid by `payBy`, the order is cancelled and the booking amount kept.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 201 | `{ payment: { id, kind: balance, orderId, ... }, gateway: { provider, keyId, orderId, amountPaise, currency }, prefill }` |
| 404 | Not your order |
| 409 | `INVALID_ORDER_STATE` (no balance due, or the time to pay has passed) |
| 429 | `RATE_LIMITED` |
| 502 | `PAYMENT_GATEWAY_UNAVAILABLE` |

### POST /orders/{id}/approve

**Approve the latest draft** · Access: Buyer

Services posted on Instagram move to `approved` (the creator has 72 hours to post); others are completed.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 409 | `INVALID_ORDER_STATE` (no draft waiting) |

### POST /orders/{id}/request-revision

**Ask for changes to the latest draft** · Access: Buyer

Uses one of the service's included revisions. The creator gets at least 72 hours, even past the delivery date.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `feedback` | string | yes | min length 10, max length 2000 |

```json
{
  "feedback": "Please show the hood in the first three seconds."
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 409 | `NO_REVISIONS_LEFT` or `INVALID_ORDER_STATE` |

### POST /orders/{id}/cancel

**Cancel an order (before paying the balance, or once the creator is late)** · Access: Buyer

Before the creator accepts, the booking amount is refunded in full. After the creator accepts and before the balance is paid, the booking amount is kept. Once the creator misses the delivery or posting date, everything paid is refunded except the platform fee. Brands see only the amount: a late order carries `lateCancelRefundPaise`.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `note` | string | no | max length 1000 |

```json
{
  "note": "The creator missed our launch date"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ order: { id, number, status, late, service, brief, creator, buyer, pricePaise (fee included)/totalPaise/bookingPaise/balancePaise/paidPaise/balancePaidAt/lateCancelRefundPaise? (brand), pricePaise/feePaise/feeBps (admin) or earningsPaise/payoutStatus (creator), acceptBy, payBy, deliverBy, reviewBy, postBy, revisionsUsed, drafts: [{ id, url?, files: [{ index, name, contentType, sizeBytes }], note, decision, feedback }], livePostUrl, dispute?: { id, status, openedAt }, review?: { rating, at }, paymentId/balancePaymentId (brand, for receipts), cancellation?, refund? (brand: amount only; admin also retainedPaise), events, actions } }`. `actions` may include `open_dispute`, `dispute_message` (while a dispute is open, nothing else) and `review` (brand). |
| 409 | `INVALID_ORDER_STATE` (balance paid and the creator on time, or already finished) |

## Payments

Razorpay webhooks

### POST /payments/razorpay/webhook

**Razorpay webhook** · Access: Razorpay (signed webhook)

Called by Razorpay with an `X-Razorpay-Signature` header (HMAC-SHA256 of the raw body with `RAZORPAY_WEBHOOK_SECRET`). Handles `payment.captured` and `order.paid` (creates the orders, or starts the work for a balance, if the browser did not), `payment.failed`, `refund.processed` and `refund.failed`. Every event is idempotent.

| Status | Meaning |
| --- | --- |
| 200 | `{ received: true, result }` |
| 400 | `INVALID_SIGNATURE` |

## Payouts

A creator's bank details and earnings

### GET /payouts/account

**Where the creator is paid (masked)** · Access: Creator

| Status | Meaning |
| --- | --- |
| 200 | `{ account: null \| { method: bank \| upi, accountHolderName, accountLast4?, ifsc?, upiId?, updatedAt } }`. `upi` only for details saved before payouts became bank-only. |

### PUT /payouts/account

**Save bank account details for payouts** · Access: Creator

Bank accounts only (UPI is not accepted for now). The account number is stored encrypted and only ever shown in full to admins making a payout. Saving replaces any earlier details, including old UPI details.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `method` | `bank` | no | default `"bank"` |
| `accountHolderName` | string | yes | min length 2, max length 100 |
| `accountNumber` | string | yes | pattern `^\d{9,18}$` |
| `ifsc` | string | yes | e.g. HDFC0001234 |

```json
{
  "method": "bank",
  "accountHolderName": "Priya Sharma",
  "accountNumber": "50100012345678",
  "ifsc": "HDFC0001234"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ account }` (masked) |
| 400 | `VALIDATION_ERROR` with per-field details |

### GET /payouts/earnings

**The creator's earnings and payouts** · Access: Creator

| Status | Meaning |
| --- | --- |
| 200 | `{ pendingPaise (completed, not paid out), inProgressPaise, paidPaise, pendingOrders, payouts }` |

## Notifications

In-app notifications for brands and creators. The same events are also sent by email and SMS when the user has an address and a provider is configured (MESSAGING_PROVIDER)

### GET /notifications

**The signed-in user's notifications, newest first** · Access: Brand or creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `unread` | query | `true` \| `false` | no |  |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, type, title, body, link?, orderId?, read, createdAt }], unreadCount, pagination }`. Kept for 180 days. |

### GET /notifications/unread-count

**Unread notifications (for the bell badge)** · Access: Brand or creator

| Status | Meaning |
| --- | --- |
| 200 | `{ unreadCount }` |

### POST /notifications/read-all

**Mark every notification read** · Access: Brand or creator

| Status | Meaning |
| --- | --- |
| 200 | `{ updated, unreadCount: 0 }` |

### POST /notifications/{id}/read

**Mark one notification read** · Access: Brand or creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ notification, unreadCount }` |
| 404 | Not found |

## Draft uploads

Creators upload draft files straight to storage (AWS S3, or local disk in development) with short-lived signed URLs, then attach them to a draft

### POST /orders/{id}/uploads

**Start uploading a draft file** · Access: Creator

Returns a signed URL valid for an hour. PUT the file's bytes to `target.url` with `target.headers` (the exact Content-Type, and the declared size), then send `upload.id` in POST /orders/{id}/drafts within 24 hours; unused uploads are deleted. MP4, MOV or WebM videos up to 500 MB; JPG, PNG or WebP images up to 25 MB.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `fileName` | string | yes | max length 200 |
| `contentType` | `video/mp4` \| `video/quicktime` \| `video/webm` \| `image/jpeg` \| `image/png` \| `image/webp` | yes |  |
| `sizeBytes` | integer | yes | min 1 |

```json
{
  "fileName": "reel-draft.mp4",
  "contentType": "video/mp4",
  "sizeBytes": 1048576
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ upload: { id, fileName, contentType, sizeBytes }, target: { url, method: PUT, headers, expiresAt } }` |
| 400 | `UNSUPPORTED_FILE_TYPE`, `FILE_TOO_LARGE` or `VALIDATION_ERROR` |
| 404 | Not found |
| 409 | `INVALID_ORDER_STATE` (not working on the order, or a dispute is open) |
| 429 | `TOO_MANY_UPLOADS` (20 unfinished uploads on the order) or `RATE_LIMITED` |

### GET /orders/{id}/drafts/{draftId}/files/{index}

**A 15-minute link to a draft file** · Access: Brand or creator of the order

For the order's brand and creator. Opens in the browser (videos play inline) unless `download=true`.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |
| `draftId` | path | string | yes |  |
| `index` | path | integer | yes | `index` from `drafts[].files[]` |
| `download` | query | `true` \| `false` | no |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ url, expiresAt, name, contentType, sizeBytes }` |
| 404 | Not found |

### GET /uploads/local/{key}

**Development storage: serve a file** · Access: Public

Only with STORAGE_PROVIDER=local. Use the URL from the draft file link exactly as given.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `key` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | The file |
| 403 | `LINK_EXPIRED` or `INVALID_SIGNATURE` |
| 404 | Not found |

### PUT /uploads/local/{key}

**Development storage: receive an upload** · Access: Public

Only with STORAGE_PROVIDER=local. Stands in for an S3 presigned URL: use the URL from POST /orders/{id}/uploads exactly as given. With S3 the browser uploads to S3 instead.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `key` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | Stored |
| 400 | `CONTENT_TYPE_MISMATCH` or `SIZE_MISMATCH` |
| 403 | `LINK_EXPIRED` or `INVALID_SIGNATURE` |
| 404 | Storage is not local |

## Disputes

The brand or creator raises a problem with an order; the order is paused until an admin resolves it

### GET /orders/{id}/dispute

**The order's latest dispute** · Access: Brand or creator of the order

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ dispute: null \| { id, status: open \| resolved, reason, reasonLabel, openedBy, openedAt, messages: [{ id, by: buyer \| creator \| admin, mine, text, links, at }], resolution? } }` |
| 404 | Not found |

### POST /orders/{id}/dispute

**Open a dispute** · Access: Brand or creator of the order

While work is under way (in progress, draft in review, revision requested, approved), or within 7 days of completion before the creator is paid. The order is paused: no actions, deadlines, auto-approval or payout until an admin resolves it. The other side is notified.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `reason` | `not_delivered` \| `poor_quality` \| `not_as_briefed` \| `brand_unresponsive` \| `scope_change` \| `other` | yes |  |
| `description` | string | yes | min length 20, max length 2000 |
| `links` | string[] | no | max 5 items |

```json
{
  "reason": "not_delivered",
  "description": "The draft was due three days ago and the creator has not replied to messages.",
  "links": []
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ dispute, order }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 404 | Not found |
| 409 | `DISPUTE_NOT_ALLOWED` (wrong status, already open, paid out, or past 7 days) |

### POST /orders/{id}/dispute/messages

**Add to the open dispute** · Access: Brand or creator of the order

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `text` | string | yes | min length 2, max length 2000 |
| `links` | string[] | no | max 5 items |

```json
{
  "text": "Here is the chat history with the creator.",
  "links": []
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ dispute }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `DISPUTE_NOT_OPEN` |

## Reviews

Brands rate creators after an order is completed

### POST /orders/{id}/review

**Rate the creator** · Access: Brand

Once per completed order, within 30 days of completion. Updates the creator's average rating.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `rating` | integer | yes | min 1, max 5 |
| `comment` | string | no | max length 1000 |

```json
{
  "rating": 5,
  "comment": "Great reel, delivered early."
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ review: { id, rating, comment, hidden, createdAt } }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `REVIEW_NOT_ALLOWED` (not completed, already rated, or past 30 days) |

## Receipts

Payment receipts for brands (not tax invoices; GST is not charged)

### GET /receipts/{paymentId}

**A receipt for one of the brand's payments** · Access: Brand

`paymentId` and `balancePaymentId` come from the order. Booking receipts list every order in the checkout.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `paymentId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ receipt: { number, paymentId, kind, issuedAt, business, billedTo, items: [{ orderId, orderNumber, description, orderTotalPaise, amountPaise }] (no fee breakdown), totalPaise, currency, method, provider, gatewayPaymentId, refunds, note } }` |
| 404 | Not found or not paid |

## Campaigns

Brands post a requirement; once an admin approves it, listed creators apply with their own price and a pitch, and the brand hires one or more of them (a booking payment that creates an already accepted order)

### POST /campaigns

**Post a requirement (brand)** · Access: Buyer

The post waits for an admin to approve it (`pending_review`) before creators can see it. Up to 20 posts waiting for review or open per brand.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `title` | string | yes | min length 5, max length 120 |
| `categoryId` | string | yes | Type of content (service category id from GET /catalog) |
| `description` | string | yes | Product, key message, do's and don'ts, dates; min length 30, max length 3000 |
| `links` | string[] | no | max 5 items |
| `nicheIds` | string[] | no | max 3 items |
| `city` | string | no | Preferred creator city (shown to creators; max length 80 |
| `languages` | string[] | no | From `languages` in GET /catalog; max 5 items |
| `budgetMinPaise` | integer | no | Per creator, in what the brand pays |
| `budgetMaxPaise` | integer | no |  |
| `applyBy` | string | yes | At least an hour and at most 60 days ahead; date-time |
| `creatorsNeeded` | integer | no | min 1, max 20, default `1` |
| `coverUploadId` | string | no | From POST /uploads/images; null removes the cover |

```json
{
  "title": "Monsoon jacket launch reel",
  "categoryId": "<id>",
  "description": "A 30-second outdoor Reel showing our new monsoon jacket in the rain. Tag @ourbrand and mention free shipping.",
  "links": [
    "https://example.com/monsoon-jacket"
  ],
  "nicheIds": [
    "<id>"
  ],
  "city": "Mumbai",
  "languages": [
    "Hindi",
    "English"
  ],
  "budgetMinPaise": 500000,
  "budgetMaxPaise": 1500000,
  "applyBy": "2030-01-31T18:30:00.000Z",
  "creatorsNeeded": 2
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ campaign }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | TOO_MANY_CAMPAIGNS |

### GET /campaigns/mine

**The brand's posts, newest first** · Access: Buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `status` | query | `pending_review` \| `open` \| `rejected` \| `closed` | no |  |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, title, category, status, acceptingApplications, applyBy, creatorsNeeded, hiredCount, applicationsCount, awaitingDecision, budgetMinPaise?, budgetMaxPaise?, rejection?, closed? }], pagination }` |

### GET /campaigns/mine/{id}

**One of the brand's posts with its applications** · Access: Buyer

Each application's `pricePaise` is what the brand would pay (the platform fee is built in and never shown). Withdrawn applications are left out. `username` is present only for creators the brand has already booked.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ campaign, applications: [{ id, status, creator: { id, name, username?, profilePictureUrl, city, rating, listed }, pricePaise, deliveryDays, revisionsIncluded, pitch, declineNote?, orderId?, createdAt }] }` |
| 404 | Not found |

### PUT /campaigns/mine/{id}

**Edit a post waiting for review or not approved** · Access: Buyer

The post goes back to `pending_review`. Approved posts cannot be edited; close them and post again.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `title` | string | yes | min length 5, max length 120 |
| `categoryId` | string | yes | Type of content (service category id from GET /catalog) |
| `description` | string | yes | Product, key message, do's and don'ts, dates; min length 30, max length 3000 |
| `links` | string[] | no | max 5 items |
| `nicheIds` | string[] | no | max 3 items |
| `city` | string | no | Preferred creator city (shown to creators; max length 80 |
| `languages` | string[] | no | From `languages` in GET /catalog; max 5 items |
| `budgetMinPaise` | integer | no | Per creator, in what the brand pays |
| `budgetMaxPaise` | integer | no |  |
| `applyBy` | string | yes | At least an hour and at most 60 days ahead; date-time |
| `creatorsNeeded` | integer | no | min 1, max 20, default `1` |
| `coverUploadId` | string | no | From POST /uploads/images; null removes the cover |

```json
{
  "title": "Monsoon jacket launch reel",
  "categoryId": "<id>",
  "description": "A 30-second outdoor Reel showing our new monsoon jacket in the rain. Tag @ourbrand and mention free shipping.",
  "applyBy": "2030-01-31T18:30:00.000Z",
  "creatorsNeeded": 1
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ campaign }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | INVALID_CAMPAIGN_STATE |

### POST /campaigns/mine/{id}/close

**Close a post (no more applications or hires)** · Access: Buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ campaign }` |
| 409 | Already closed |

### PATCH /campaigns/applications/{id}

**Shortlist or pass on an application (brand)** · Access: Buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `status` | `shortlisted` \| `declined` | yes |  |
| `note` | string | no | Shown to the creator when declining; max length 500 |

```json
{
  "status": "shortlisted"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ application: { id, status, declineNote? } }` |
| 409 | INVALID_APPLICATION_STATE |

### POST /campaigns/applications/{id}/hire

**Hire a creator (starts the booking payment)** · Access: Buyer

Returns a checkout session for the booking amount, like POST /checkout; finish it with POST /checkout/{paymentId}/verify. Once paid, the order is created already accepted by the creator (`awaiting_payment` for the balance, or `in_progress` if the booking covered everything), the application becomes `hired`, and the post closes when every place is filled. Asking again resumes the same payment.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 201 | `{ payment, gateway, prefill }` |
| 409 | INVALID_APPLICATION_STATE, INVALID_CAMPAIGN_STATE, CAMPAIGN_FILLED, CREATOR_UNAVAILABLE or CATEGORY_UNAVAILABLE |

### GET /campaigns/open

**Open brand posts (listed creators)** · Access: Creator

Approved posts still taking applications, newest first. `budget` is in creator prices (what the creator would earn). Creators who are not listed get 403 CREATOR_NOT_LISTED.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `category` | query | string | no | Category slug |
| `niche` | query | string | no | Niche slug |
| `brand` | query | string | no | Only this brand's posts (user id) |
| `q` | query | string | no | Words in the title; max length 80 |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, title, category, niches, city, languages, brand: { name }, budget?: { minPaise?, maxPaise? }, applyBy, creatorsNeeded, hiredCount, applicationsCount, acceptingApplications, closed, myApplication? }], pagination }` |
| 403 | CREATOR_NOT_LISTED |

### GET /campaigns/open/{id}

**One brand post (open, or one the creator applied to)** · Access: Creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ campaign: { …list fields, description, links, myApplication? } }` |
| 403 | CREATOR_NOT_LISTED |
| 404 | Not found |

### POST /campaigns/open/{id}/applications

**Apply to a post with a quote and pitch** · Access: Creator

One application per creator and post; a withdrawn application can be sent again.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `pricePaise` | integer | yes | The creator's price (what they earn); must be inside the category's range |
| `deliveryDays` | integer | yes | min 1, max 60 |
| `revisionsIncluded` | integer | no | min 0, max 5, default `1` |
| `pitch` | string | yes | min length 20, max length 1500 |

```json
{
  "pricePaise": 800000,
  "deliveryDays": 5,
  "revisionsIncluded": 1,
  "pitch": "I shoot rainy-day fashion Reels every week for 50k followers in Mumbai."
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ application }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 403 | CREATOR_NOT_LISTED |
| 409 | ALREADY_APPLIED or APPLICATIONS_CLOSED |

### GET /campaigns/my-applications

**The creator's applications, latest first** · Access: Creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, status, pricePaise, deliveryDays, revisionsIncluded, pitch, declineNote?, orderId?, campaign: { id, title, category, brand, closed } }], pagination }` |

### PUT /campaigns/my-applications/{id}

**Change a quote or pitch (before the brand acts on it)** · Access: Creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `pricePaise` | integer | yes | The creator's price (what they earn); must be inside the category's range |
| `deliveryDays` | integer | yes | min 1, max 60 |
| `revisionsIncluded` | integer | no | min 0, max 5, default `1` |
| `pitch` | string | yes | min length 20, max length 1500 |

```json
{
  "pricePaise": 750000,
  "deliveryDays": 5,
  "revisionsIncluded": 1,
  "pitch": "I shoot rainy-day fashion Reels every week for 50k followers in Mumbai."
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ application }` |
| 409 | INVALID_APPLICATION_STATE |

### POST /campaigns/my-applications/{id}/withdraw

**Withdraw an application (before being hired)** · Access: Creator

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ application }` |
| 409 | INVALID_APPLICATION_STATE |

## Feed

Brands see listed creators in their niches; approved creators see open campaign posts in theirs. Follows, likes, saves and comments between the two

### GET /feed

**One page of the signed-in person's feed** · Access: Signed-in creator or buyer

Niche matches first, then posts open to every niche (creators), then suggestions. Every page is ranked as of the first one, so new posts do not shift the list while scrolling.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `tab` | query | `for_you` \| `following` \| `saved` | no | default `"for_you"` |
| `cursor` | query | string | no | nextCursor from the previous page |
| `limit` | query | integer | no | max 20, default `8` |

| Status | Meaning |
| --- | --- |
| 200 | `{ items: [{ type, id, reason, following, engagement, creator?, media?, campaign? }], nextCursor, needsNiches }` |
| 400 | INVALID_CURSOR |
| 403 | CREATOR_NOT_LISTED |

### GET /feed/rail

**Followed accounts with new content, and suggestions** · Access: Signed-in creator or buyer

| Status | Meaning |
| --- | --- |
| 200 | `{ stories: [{ id, name, imageUrl, detail, hasNew }], suggestions: [{ id, name, imageUrl, detail }] }` |
| 403 | CREATOR_NOT_LISTED |

### GET /follows/followers

**The signed-in person's followers, latest first** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, role, name, handle?, imageUrl, available, following, since }], counts, pagination }` |

### GET /follows/following

**Accounts the signed-in person follows, latest first** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, role, name, handle?, imageUrl, available, following, since }], counts, pagination }` |

### GET /follows/{userId}

**Whether you follow an account, and its counts** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `userId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ following, counts: { followers, following } }` |

### PUT /follows/{userId}

**Follow an account** · Access: Signed-in creator or buyer

Brands follow listed creators and approved creators follow brands. Safe to repeat.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `userId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ following, counts: { followers, following } }` |
| 403 | CREATOR_NOT_LISTED |
| 404 | Not found or not visible |

### DELETE /follows/{userId}

**Unfollow an account** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `userId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ following, counts: { followers, following } }` |

### GET /engagement/{type}/{id}

**Likes and comments on a creator or campaign post** · Access: Signed-in creator or buyer

Brands can open listed creators; approved creators can open posts that are open or that they applied to; owners can open their own.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ engagement: { likes, comments, liked, saved }, isOwner }` |
| 404 | Not found |

### PUT /engagement/{type}/{id}/like

**Like (safe to repeat)** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ engagement: { likes, comments, liked, saved } }` |
| 403 | OWN_POST |
| 404 | Not found |

### DELETE /engagement/{type}/{id}/like

**Undo a like** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ engagement: { likes, comments, liked, saved } }` |

### PUT /engagement/{type}/{id}/save

**Save (safe to repeat)** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ engagement: { likes, comments, liked, saved } }` |
| 403 | OWN_POST |
| 404 | Not found |

### DELETE /engagement/{type}/{id}/save

**Undo a save** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ engagement: { likes, comments, liked, saved } }` |

### GET /engagement/{type}/{id}/comments

**Comments, newest first** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |
| `before` | query | string | no | nextBefore from the previous page |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, body, author: { id, role, name, imageUrl, isOwner }, mine, canDelete, createdAt }], total, nextBefore }` |
| 404 | Not found |

### POST /engagement/{type}/{id}/comments

**Write a comment** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `type` | path | `creator` \| `campaign` | yes |  |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `body` | string | yes | min length 1, max length 500 |

```json
{
  "body": "Love this brief! Is travel covered?"
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ comment }` |
| 400 | VALIDATION_ERROR or CONTACT_DETAILS_NOT_ALLOWED (phone, email, link or messaging app) |
| 404 | Not found |
| 409 | DUPLICATE_COMMENT |

### DELETE /engagement/comments/{id}

**Delete a comment** · Access: Signed-in creator or buyer

By its author, or by the owner of the profile or post it is on.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 204 | Deleted |
| 404 | Not found |

### POST /engagement/comments/{id}/report

**Report a comment to our team** · Access: Signed-in creator or buyer

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `reason` | `spam` \| `abuse` \| `contact_details` \| `other` | yes |  |

```json
{
  "reason": "spam"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ reported: true }` |
| 403 | OWN_COMMENT |
| 404 | Not found |

## Brands

A brand's own profile (its niches drive its feed) and its public page

### GET /brands/me

**The brand's own profile** · Access: Buyer

| Status | Meaning |
| --- | --- |
| 200 | `{ brand: { id, name, logoUrl, about, website, city, niches, joinedAt, followers, following, openCampaigns }, complete }` |

### PUT /brands/me

**Save the brand profile** · Access: Buyer

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | no | Brand name; unchanged when left out; min length 2, max length 80 |
| `about` | string | no | No phone numbers, emails or links; max length 600 |
| `website` | string | no | https only |
| `city` | string | no | max length 60 |
| `nicheIds` | string[] | yes | max 5 items |
| `logoUploadId` | string | no | From POST /uploads/images; null removes the logo |

```json
{
  "name": "Acme Rainwear",
  "about": "Rainwear for city life.",
  "website": "https://example.com",
  "city": "Mumbai",
  "nicheIds": [
    "<id>"
  ]
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ brand: { id, name, logoUrl, about, website, city, niches, joinedAt, followers, following, openCampaigns }, complete }` |
| 400 | `VALIDATION_ERROR` with per-field details |

### GET /brands/{id}

**A brand's public page** · Access: Public

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ brand: { id, name, logoUrl, about, website, city, niches, joinedAt, followers, following, openCampaigns } }` |
| 404 | Not found, or the brand has no profile and no approved post |

### POST /uploads/images

**Start uploading a logo, campaign cover or creator photo** · Access: Buyer or creator

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `purpose` | `brand_logo` \| `campaign_cover` \| `creator_photo` | yes | `creator_photo` for creators, the others for brands |
| `fileName` | string | yes | max length 300 |
| `contentType` | `image/jpeg` \| `image/png` \| `image/webp` | yes |  |
| `sizeBytes` | integer | yes | min 1 |

```json
{
  "purpose": "campaign_cover",
  "fileName": "cover.jpg",
  "contentType": "image/jpeg",
  "sizeBytes": 204800
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ upload: { id }, target: { url, method, headers, expiresAt } }`: PUT the file to target.url |
| 400 | UNSUPPORTED_FILE_TYPE or FILE_TOO_LARGE (8 MB) |
| 403 | The purpose is for the other role |

## Admin comments

Reported and hidden comments

### GET /admin/comments

**Comments, most reported or newest first** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `filter` | query | `all` \| `reported` \| `hidden` | no | default `"all"` |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, body, hidden, hiddenReason, openReports, reportReasons, author, target, createdAt }], counts: { reported }, pagination }` |

### PATCH /admin/comments/{id}

**Hide or keep a comment** · Access: Admin

Either decision settles the comment's open reports.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `hidden` | boolean | yes |  |
| `reason` | string | no | Required when hiding; min length 5, max length 500 |

```json
{
  "hidden": true,
  "reason": "Abusive language"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ comment: { id, hidden, hiddenReason } }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 404 | Not found |

## Admin creators

### GET /admin/creators

**Creators with verification, profile review and Instagram status** · Access: Admin

Creators waiting on an admin (pending verification or submitted profile) come first, oldest first.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `verification` | query | `unverified` \| `pending` \| `approved` \| `rejected` | no |  |
| `instagram` | query | `active` \| `revoked` \| `expired` \| `disconnected` \| `none` | no |  |
| `profile` | query | `draft` \| `submitted` \| `approved` \| `changes_requested` \| `rejected` \| `suspended` | no | Profile review status |
| `changed` | query | `true` | no | Only approved profiles edited since approval |
| `q` | query | string | no | Name, email, phone digits or Instagram handle |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data, pagination }` |

### GET /admin/creators/{id}

**Creator detail (profile, niches, services, completion, visibility, Instagram data, recent posts, history)** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | Detail |
| 404 | Not a creator |

### PATCH /admin/creators/{id}/verification

**Approve or reject a creator's verification** · Access: Admin

Rejecting needs a reason (shown to the creator). Approving an Instagram-based request needs an active connection. Audit-logged.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `decision` | `approve` \| `reject` | yes |  |
| `reason` | string | no | max length 500 |

```json
{
  "decision": "approve"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ profile }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `NOTHING_TO_REVIEW` or `INSTAGRAM_NOT_ACTIVE` |

### PATCH /admin/creators/{id}/status

**Moderate the creator profile** · Access: Admin

approve (from submitted or suspended, or from approved when edited since approval; needs approved Instagram verification and a complete profile), request_changes (from submitted or approved), reject (from submitted), suspend (from approved). Every action except approve needs a reason, which the creator sees. Audit-logged.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `action` | `approve` \| `request_changes` \| `reject` \| `suspend` | yes |  |
| `reason` | string | no | min length 5, max length 500 |

```json
{
  "action": "approve"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ profile }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `INVALID_TRANSITION`, `VERIFICATION_NOT_APPROVED`, `PROFILE_INCOMPLETE` or `CONFLICT` |

## Admin catalog

### GET /admin/catalog

**All niches and service categories, including inactive ones** · Access: Admin

| Status | Meaning |
| --- | --- |
| 200 | `{ niches, serviceCategories }` |

### POST /admin/catalog/niches

**Add a niche** · Access: Admin

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | string | yes | pattern `^[a-z0-9]+(-[a-z0-9]+)*$` |
| `name` | string | yes |  |
| `sortOrder` | integer | no |  |

```json
{
  "slug": "cricket",
  "name": "Cricket"
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ niche }` |
| 409 | `SLUG_TAKEN` |

### PATCH /admin/catalog/niches/{id}

**Rename, reorder or (de)activate a niche** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | no |  |
| `active` | boolean | no |  |
| `sortOrder` | integer | no |  |

```json
{
  "active": false
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ niche }` |

### POST /admin/catalog/service-categories

**Add a service category with price limits in paise** · Access: Admin

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | string | yes |  |
| `name` | string | yes |  |
| `description` | string | no | max length 300 |
| `minPricePaise` | integer | yes | min 10000 |
| `maxPricePaise` | integer | yes | max 100000000 |
| `requiresPosting` | boolean | no | Orders end with a live Instagram post link. False for UGC. |
| `sortOrder` | integer | no |  |

```json
{
  "slug": "youtube-short",
  "name": "YouTube Short",
  "description": "A short vertical video on YouTube",
  "minPricePaise": 50000,
  "maxPricePaise": 50000000
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ serviceCategory }` |
| 409 | `SLUG_TAKEN` |

### PATCH /admin/catalog/service-categories/{id}

**Update a service category (existing services keep their price until edited)** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | no |  |
| `description` | string | no |  |
| `minPricePaise` | integer | no |  |
| `maxPricePaise` | integer | no |  |
| `requiresPosting` | boolean | no | Orders end with a live Instagram post link. False for UGC. |
| `active` | boolean | no |  |
| `sortOrder` | integer | no |  |

```json
{
  "maxPricePaise": 40000000
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ serviceCategory }` |

## Admin orders

### GET /admin/orders

**All orders** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `status` | query | string | no | A status, or `active`, `completed`, `cancelled` |
| `q` | query | string | no | Order number, or the brand's or creator's name, email or phone |
| `late` | query | `true` | no | Only orders past the delivery or posting date |
| `refund` | query | `pending` \| `failed` | no | Only refunds in this state |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data, pagination }` |

### GET /admin/orders/{id}

**Order detail with contacts, payments and refund details** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ order, contacts: { buyer, creator }, payments: [{ kind: booking \| balance, status, gatewayPaymentId, amountPaise, ... }] }`. `order.refund.parts` lists the Razorpay refund taken from each payment. |
| 404 | Not found |

### GET /admin/orders/{id}/drafts/{draftId}/files/{index}

**A 15-minute link to a draft file** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |
| `draftId` | path | string | yes |  |
| `index` | path | integer | yes |  |
| `download` | query | `true` \| `false` | no |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ url, expiresAt, name, contentType, sizeBytes }` |
| 404 | Not found |

### POST /admin/orders/{id}/cancel

**Cancel an order and choose the refund** · Access: Admin

`policy`: before the balance is paid, refunds everything paid; after, everything except the platform fee. `full` refunds everything paid; `none` refunds nothing. Refunds come from the balance payment first, then from the booking payment.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `note` | string | yes | min length 5, max length 1000 |
| `refund` | `policy` \| `full` \| `none` | no | default `"policy"` |

```json
{
  "note": "Creator unreachable for 5 days",
  "refund": "policy"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ order }` |
| 409 | `INVALID_ORDER_STATE` (completed or already cancelled) |

### POST /admin/orders/{id}/retry-refund

**Retry refund parts that failed or never started** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ order }` |
| 409 | `REFUND_NOT_RETRYABLE` |

## Admin settings

### GET /admin/settings

**Platform settings (platform fee, booking amount, receipt details)** · Access: Admin

| Status | Meaning |
| --- | --- |
| 200 | `{ settings: { platformFeeBps, bookingAmountPaise, business: { legalName, address?, email?, gstin? }, updatedAt } }` |

### PATCH /admin/settings

**Change the platform fee, booking amount or receipt details** · Access: Admin

The fee and booking amount apply to new carts and checkouts; existing orders keep what they were booked with. The fee is built into the prices brands see and is never shown to them on its own. `business` is printed on receipts; an empty string clears a field. Send at least one field.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `platformFeeBps` | integer | no | Basis points: 1500 = 15%; min 0, max 5000 |
| `bookingAmountPaise` | integer | no | Paid per service at checkout: 50000 = ₹500; min 100, max 10000000 |
| `business` | object | no |  |

```json
{
  "platformFeeBps": 1500,
  "bookingAmountPaise": 50000,
  "business": {
    "legalName": "Influenzaa",
    "address": "Mumbai, Maharashtra",
    "email": "billing@example.com",
    "gstin": ""
  }
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ settings }` |
| 400 | `VALIDATION_ERROR` with per-field details |

## Admin payouts

Paying creators for completed orders (transfers are made outside Influenzaa and recorded here)

### GET /admin/payouts/owed

**Creators owed money for completed orders, largest first** · Access: Admin

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ creator, amountPaise, orders, oldestCompletedAt, account (masked) \| null }] }` |

### GET /admin/payouts/owed/{creatorId}

**What one creator is owed, with full payout details** · Access: Admin

Includes the full bank account number, so every call is written to the audit log.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `creatorId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ creator, account, orders, amountPaise }` |
| 404 | Not found |

### GET /admin/payouts

**Payouts recorded so far** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `creatorId` | query | string | no |  |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ creator, amountPaise, orders, method, destination, reference, note, paidAt, paidBy }], pagination }` |

### POST /admin/payouts

**Record a payout made to a creator** · Access: Admin

Make the transfer first (bank or UPI), then record it with the reference. Marks the chosen completed orders as paid out; an order can be paid out only once.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `creatorId` | string | yes |  |
| `orderIds` | string[] | yes | max 200 items |
| `reference` | string | yes | Bank UTR or UPI reference; min length 4, max length 100 |
| `note` | string | no | max length 500 |

```json
{
  "creatorId": "<id>",
  "orderIds": [
    "<id>"
  ],
  "reference": "UTR123456789012",
  "note": "Weekly payout"
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ payout: { id, amountPaise, orders, reference, paidAt } }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | `NO_PAYOUT_ACCOUNT` or `ORDERS_NOT_PAYABLE` (not completed, another creator's, or already paid out) |

## Admin disputes

### GET /admin/disputes

**Disputes, open ones first (oldest first)** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `status` | query | `open` \| `resolved` | no |  |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, orderId, orderNumber, status, reason, reasonLabel, openedBy, buyer, creator, messages, openedAt, updatedAt, outcome? }], pagination }` |

### GET /admin/disputes/{id}

**A dispute with the order and both sides' contact details** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ dispute, order, maxRefundPaise, contacts: { buyer, creator } }` |
| 404 | Not found |

### POST /admin/disputes/{id}/messages

**Reply on a dispute (both sides see it, as Influenzaa support)** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `text` | string | yes | min length 2, max length 2000 |
| `links` | string[] | no | max 5 items |

```json
{
  "text": "Please share the draft within two days.",
  "links": []
}
```

| Status | Meaning |
| --- | --- |
| 201 | Same as GET /admin/disputes/{id} |
| 409 | `DISPUTE_NOT_OPEN` |

### POST /admin/disputes/{id}/resolve

**Resolve a dispute** · Access: Admin

`continue`: the order resumes where it was, and a deadline that passed is extended (48 hours to deliver, 72 hours to review or post). `complete`: the order is completed and the creator is paid in full. `refund`: the order is cancelled and `refundPaise` (0 up to what the brand paid) is refunded; the rest is kept and the creator is not paid. Both sides are notified with the note.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `outcome` | `continue` \| `complete` \| `refund` | yes |  |
| `refundPaise` | integer | no | Required for refund; min 0 |
| `note` | string | yes | min length 10, max length 2000 |

```json
{
  "outcome": "continue",
  "note": "The creator will deliver within two days."
}
```

| Status | Meaning |
| --- | --- |
| 200 | Same as GET /admin/disputes/{id} |
| 400 | `VALIDATION_ERROR` or `INVALID_REFUND` (more than the brand paid) |
| 409 | `DISPUTE_NOT_OPEN` (already resolved, or the order changed) |

## Admin reviews

### GET /admin/reviews

**Reviews, newest first** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `hidden` | query | `true` \| `false` | no |  |
| `maxRating` | query | integer | no | e.g. 2 for 1 and 2 star reviews; min 1, max 5 |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, orderId, orderNumber, serviceTitle, rating, comment, hidden, hiddenReason, buyer, creator, createdAt }], pagination }` |

### PATCH /admin/reviews/{id}

**Hide or restore a review** · Access: Admin

Hidden reviews are not public and do not count toward the creator's rating.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `hidden` | boolean | yes |  |
| `reason` | string | no | Required when hiding; min length 5, max length 500 |

```json
{
  "hidden": true,
  "reason": "Contains personal contact details"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ review: { id, hidden, hiddenReason } }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 404 | Not found |

## Admin campaigns

Review brand posts before creators see them, and close posts

### GET /admin/campaigns

**Brand posts (waiting for review are oldest first)** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `status` | query | `pending_review` \| `open` \| `rejected` \| `closed` | no |  |
| `q` | query | string | no | max length 80 |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 50, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ …post, brand: { id, name } }], counts: { pending_review }, pagination }` |

### GET /admin/campaigns/{id}

**One post with every application (creator price and listed price)** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | `{ campaign: { …, brand, review? }, applications: [{ …, creatorPricePaise, listedPricePaise }] }` |
| 404 | Not found |

### POST /admin/campaigns/{id}/review

**Approve or reject a post waiting for review** · Access: Admin

Approving makes the post visible to listed creators. The brand is told either way.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `decision` | `approve` \| `reject` | yes |  |
| `reason` | string | no | Required (10+ characters) when rejecting; shown to the brand; max length 1000 |

```json
{
  "decision": "approve"
}
```

| Status | Meaning |
| --- | --- |
| 200 | Same as GET /admin/campaigns/{id} |
| 400 | `VALIDATION_ERROR` with per-field details |
| 409 | Not waiting for review |

### POST /admin/campaigns/{id}/close

**Close (remove) a post** · Access: Admin

Orders already placed from the post are not affected.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `reason` | string | yes | Shown to the brand; min length 10, max length 1000 |

```json
{
  "reason": "Asks creators for contact details outside the platform."
}
```

| Status | Meaning |
| --- | --- |
| 200 | Same as GET /admin/campaigns/{id} |
| 409 | Already closed |

## Contact

The website's contact page (public)

### GET /contact

**Business contact details and message topics** · Access: Public

The legal name, address and email admins set under Commission (shown on the contact and legal pages), and the topics the contact form offers.

| Status | Meaning |
| --- | --- |
| 200 | `{ legalName, address?, email?, topics: [{ value, label }] }` |

### POST /contact

**Send a message to the team** · Access: Public

No sign-in needed. Limited to 5 messages an hour per IP. The team is emailed at the business email when one is set. A filled `website` field (a honeypot) is answered with 201 but not stored.

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | yes | min length 2, max length 80 |
| `email` | string | yes | email |
| `phone` | string | no | max length 20 |
| `topic` | `general` \| `brand` \| `creator` \| `payments` \| `partnership` \| `press` \| `other` | yes |  |
| `message` | string | yes | min length 20, max length 3000 |
| `website` | string | no | Honeypot. Leave empty. |

```json
{
  "name": "Riya Shah",
  "email": "riya@example.com",
  "topic": "brand",
  "message": "We want to book five food creators in Pune next month."
}
```

| Status | Meaning |
| --- | --- |
| 201 | `{ message: { id, createdAt } }` |
| 400 | `VALIDATION_ERROR` with per-field details |
| 429 | RATE_LIMITED |

## Admin contact messages

Messages sent from the contact page

### GET /admin/contact-messages

**Contact messages, newest first** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `status` | query | `new` \| `resolved` | no |  |
| `page` | query | integer | no | default `1` |
| `limit` | query | integer | no | max 100, default `20` |

| Status | Meaning |
| --- | --- |
| 200 | `{ data: [{ id, name, email, phone?, topic, topicLabel, message, status, note?, resolvedAt?, createdAt }], counts: { new }, pagination }` |

### PATCH /admin/contact-messages/{id}

**Mark a message resolved, or reopen it** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes |  |

Request body (JSON):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `status` | `new` \| `resolved` | yes |  |
| `note` | string | no | Internal note (admins only); max length 1000 |

```json
{
  "status": "resolved",
  "note": "Replied by email"
}
```

| Status | Meaning |
| --- | --- |
| 200 | `{ message }` |
| 404 | Not found |

## Admin reports

Money and order reports in India time, CSV export and receipts

### GET /admin/reports/summary

**Money and orders in a date range** · Access: Admin

Days are in India time; both dates are included (up to 366 days; default the last 30 days). `collected`: booking and balance payments received. `refunded`: refunds processed. `revenue`: platform fees on orders completed plus what was kept from orders cancelled. `now` ignores the range.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `from` | query | string | no | date |
| `to` | query | string | no | date |

| Status | Meaning |
| --- | --- |
| 200 | `{ range, collected, refunded, revenue, orders, creatorEarningsPaise, payouts, now: { owedToCreatorsPaise, ordersAwaitingPayout, heldOnActiveOrdersPaise, activeOrders, openDisputes }, daily: [{ day, collectedPaise, revenuePaise }], topCreators, topBrands }` |
| 400 | `VALIDATION_ERROR` with per-field details |

### GET /admin/reports/orders.csv

**Orders placed in a date range, as CSV** · Access: Admin

One row per order (up to 10,000), amounts in rupees. UTF-8 with a byte-order mark for Excel.

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `from` | query | string | no | date |
| `to` | query | string | no | date |

| Status | Meaning |
| --- | --- |
| 200 | text/csv |
| 400 | `VALIDATION_ERROR` with per-field details |

### GET /admin/reports/receipts/{paymentId}

**Any payment's receipt** · Access: Admin

| Parameter | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `paymentId` | path | string | yes |  |

| Status | Meaning |
| --- | --- |
| 200 | Same as GET /receipts/{paymentId} |
| 404 | Not found or not paid |
