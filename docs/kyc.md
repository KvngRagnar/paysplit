# KYC

All KYC routes require a bearer access token and operate only on the authenticated user's case. `POST /kyc/nin` accepts `{ "nin": "<11 digits>" }`; the API sends the NIN to Prembly and stores only a SHA-256 hash, the last four digits, and the result status. The full NIN and Prembly photo response are never stored or returned.

`POST /kyc/face` accepts `{ "image": "<base64>" }`, enrolls and verifies the face with consent and liveness checks, and requires both `liveness_checked` and `is_match` to pass. Image bodies are limited to 1 MiB decoded and KYC routes are rate limited.

`GET /kyc/status` returns the NIN status, face status, overall status, and current KYC tier. Tier 1 is granted only after both checks pass, in the same database transaction as the case update and audit log entry. Failed checks and provider timeouts are audited and do not raise the tier.

Configure the optional `PREMBLY_API_KEY` through validated application configuration. Prembly sandbox keys return sample data; use sandbox credentials for assessment runs.
