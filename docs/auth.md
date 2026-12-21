# Authentication API

## Endpoints

- `POST /auth/signup` — creates an account and returns access and refresh tokens.
- `POST /auth/signin` — verifies credentials and returns access and refresh tokens.
- `POST /auth/refresh` — rotates the submitted refresh token and returns a new token pair.
- `POST /auth/signout` — revokes the submitted refresh token.
- `POST /auth/password/forgot` — always returns `202`; sends reset instructions only when the account exists.
- `POST /auth/password/reset` — consumes a valid reset token once, updates the password, and revokes the user's active refresh tokens.
- `GET /me` — protected route requiring `Authorization: Bearer <access-token>`.

Authentication request bodies are validated with Zod. Auth endpoints are rate-limited to 20 requests per IP per minute. Errors use the `{ "error": { "code", "message", "requestId" } }` shape.

## Token lifetimes

- Access JWT: 15 minutes.
- Refresh token: 30 days, rotated on each use.
- Password reset token: 30 minutes and single-use.

Refresh and reset tokens contain 32 random bytes. The database stores only their SHA-256 hashes. Reusing a rotated refresh token revokes its entire token family.

## Security choices

- Passwords use Argon2id.
- Access JWTs use HS256 and `JWT_SECRET`, which must be at least 32 characters when configured and is required by the API server at startup.
- Unknown-user sign-in attempts still verify against a dummy Argon2id hash.
- Sign-up, sign-in success and failure, refresh-token reuse, password reset, and signout write audit records.
- Passwords, tokens, and Authorization headers are not logged. Console mail output omits bodies in production; development body output redacts reset-token URL parameters.
- Password-reset mail uses `SMTP` when all five SMTP settings are configured; otherwise it uses `ConsoleMailer`. `APP_BASE_URL` sets the link origin and defaults to the local API origin when unset.
