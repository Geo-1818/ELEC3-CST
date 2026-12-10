# Testing

Run `npm test`. The suite uses Node.js built-in `node:test` and `node:assert/strict`.

Coverage includes:
- order calculation, quantity and status-transition logic;
- API health, validation, missing route and authentication/authorization;
- public admin-registration prevention;
- login, invalid JWT and expired JWT;
- webhook signature, amount mismatch and duplicate events;
- mocked external API success and failure.

Actual verified result: 23 tests passed, 0 failed (see `docs/test-results.txt`).

