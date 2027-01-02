# Authentication and roles (Milestone 2)

## Roles

| Role | Signs in on | Method | Can self-register |
| --- | --- | --- | --- |
| `creator` | Website | Phone or email OTP | Yes |
| `buyer` | Website | Phone or email OTP | Yes |
| `admin` | Admin portal | Email + password | No (`npm run seed:admin`) |

Account status: `pending` (signed up, code not yet verified) → `active` → `suspended`.
Suspended accounts are rejected on the next API request, not only at the next login: every authenticated request re-checks the account's status and role.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/auth/login` | – | Send a code (log in, or sign up for new details) |
| POST | `/auth/verify-otp` | – | Verify code: start session (sets `inf_rt`), or return a sign-up pass |
| POST | `/auth/complete-signup` | sign-up pass | Choose role and details, create account, start session |
| POST | `/auth/register` | – | Older sign-up form: role and name first, then code |
| POST | `/auth/refresh` | cookie | Rotate refresh cookie, new access token |
| POST | `/auth/logout` | cookie | Revoke session |
| GET | `/auth/me` | Bearer | Current user |
| POST | `/admin/auth/login` | – | Admin login (sets `inf_admin_rt`) |
| POST | `/admin/auth/refresh` | cookie | Rotate admin session |
| POST | `/admin/auth/logout` | cookie | Revoke admin session |
| GET | `/admin/users` | Bearer (admin) | Paginated, filterable user list |

Full request and response schemas are in `api-reference.md`.

## Website flow: one entry for log in and sign up

1. `POST /auth/login` with a phone or email. A code is sent whether or not an account exists.
2. `POST /auth/verify-otp` with `purpose: "login"`:
   - existing account → `{ user, accessToken }`, signed in;
   - no account → `{ signup: { signupToken, expiresInSeconds, channel, destination } }`, no session yet.
3. New people choose **creator** or **brand** (`buyer`) and enter their details, then
   `POST /auth/complete-signup` `{ signupToken, role, name }` → `201 { user, accessToken }`.
   Creators also send `gender`, `address`, `city`, `district` and, after verifying a phone number, `email`. That email is
   kept as an unverified contact address (`creatorProfiles.contactEmail`), so it cannot be used to sign in.
   The website then uploads the profile photo (`creator_photo`) with the new session.

The sign-up pass is a 30-minute JWT signed with `OTP_SECRET` (`aud=signup`), so it can't be used as
an access token or the reverse. No account is created until step 3, so abandoned sign-ups leave
nothing behind. A pass for details that already have an active account gets `ACCOUNT_EXISTS`.

## OTP rules

- 6 digits, valid for 5 minutes and 5 wrong attempts, single use.
- Only the newest code for a phone/email and purpose is valid.
- 60 seconds between sends; at most 5 sends per phone/email per hour.
- Codes are stored as an HMAC (`OTP_SECRET`), never in plain text.
- `/auth/login` returns the same response whether or not the account exists, so it can't be used to check which numbers are registered. New details get a real code, which starts sign-up.
- `OTP_DEV_STATIC_CODE` (development only) makes every code a fixed value such as `111111`.

## Sessions

- Access token: HS256 JWT, 15 minutes, `aud` is `web` or `admin`. Admin endpoints require role `admin` **and** `aud=admin`.
- Refresh token: random opaque value in an httpOnly `SameSite=Strict` cookie, stored as an HMAC (`JWT_REFRESH_SECRET`). Lasts 30 days on the website and 12 hours in the admin portal.
- Each refresh rotates the token. Reusing an old token more than 15 seconds after it was rotated revokes the whole session family and writes an `auth.refresh_reuse_detected` audit log. The 15-second grace covers two tabs refreshing at the same moment.

## Rate limits (per IP, in-memory)

| Route | Limit |
| --- | --- |
| register / login (OTP send) | 10 / 15 min |
| verify-otp, complete-signup | 30 / 15 min |
| admin login | 10 / 15 min |
| refresh / logout | 60 / min |

## Audit log (`auditLogs` collection)

- `admin.login`: success and failure, with IP and user agent
- `auth.refresh_reuse_detected`

## Error codes

`VALIDATION_ERROR`, `ACCOUNT_EXISTS`, `SIGNUP_SESSION_INVALID`, `OTP_INVALID`, `OTP_EXPIRED`, `OTP_TOO_MANY_ATTEMPTS`,
`OTP_RESEND_TOO_SOON`, `OTP_SEND_LIMIT`, `ACCOUNT_SUSPENDED`, `ACCOUNT_INACTIVE`, `UNAUTHORIZED`,
`TOKEN_INVALID`, `FORBIDDEN`, `INVALID_CREDENTIALS`, `REFRESH_MISSING`, `REFRESH_INVALID`,
`REFRESH_EXPIRED`, `REFRESH_REVOKED`, `REFRESH_REUSED`, `RATE_LIMITED`.

## Open items

- **SMS/email provider** for OTP delivery is not chosen yet. Production won't start until one is configured.
- **Rate limits** are kept in each process's memory. Move them to a shared store (for example MongoDB, with a MongoDB store for express-rate-limit) before running more than one API task.
- **Admin portal deep links** (for example `/users`) need an SPA fallback to `index.html` when hosted on S3/CloudFront.
- **Production cookies**: set `COOKIE_SECURE=true` (the default in production). Host the website and API on the same site (for example `influenzaa.com` and `api.influenzaa.com`) so `SameSite=Strict` cookies are sent.
- **Suspending users** from the admin portal arrives with creator moderation (Milestone 4/5). The API helper `revokeAllSessions` is ready for it.
