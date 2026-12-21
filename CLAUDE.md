# PaySplit rules
- NEVER read, print, or commit .env or any secret. Only .env.example is allowed.
- All secrets come from process.env via a validated config module. Never hardcode.
- Use payment-provider TEST/sandbox keys only.
- Money is stored as integer minor units (kobo). Never use floats for money.
- Every money-moving endpoint requires an Idempotency-Key.
- Write tests for the split engine before wiring it to the API.
- Commit in small steps with clear messages.
