# Testing

Run `npm test`. The suite uses Node.js built-in `node:test` and `node:assert/strict`.

Coverage includes:
- order calculation, quantity and status-transition logic;
- API health, validation, missing route and authentication/authorization;
- public admin-registration prevention;
- login, invalid JWT and expired JWT;
- webhook signature, amount mismatch and duplicate events;
- role-targeted order, delivery, and payment notifications, user-scoped notification access, and read-state updates;
- mocked external API success and failure, cache behavior, coordinate validation and Nominatim request pacing;
- Xendit invoice mapping, provider failure, and rejection of production credentials or non-sandbox mode.

Actual verified result: 60 tests passed, 0 failed (see `docs/test-results.txt`). A screenshot of the output is still a presentation-evidence task.

