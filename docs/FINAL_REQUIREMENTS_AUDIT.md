# Requirements Audit

Compared with the attached ELEC3 case-study guide. The Render service is now deployed and its health endpoint was reachable when checked on December 11, 2026; this does not verify durable hosted data or a completed payment transaction.

| Guide section | Status | Repository evidence | Remaining work |
|---|---|---|---|
| 2. Course topics in working code | Complete locally | README topic map; ES modules, `fs` callback logging, `EventEmitter`, async API calls, and synchronous database helper | Team should be able to explain each mapped example |
| 3. Setup, scripts and sample data | Complete locally | `package.json` has `prestart`, `start`, `dev`, `seed`, and `test`; Node requirement is 22.5+; idempotent seed script | None for local setup |
| 3. Sample user/table counts | Verified in repository audit | 20 users per role and 24+ rows in each listed main table; see [DATABASE_VERIFICATION.md](DATABASE_VERIFICATION.md) | Re-run seed/count verification before presentation |
| 4. Unit/API tests | Complete locally, evidence partial | Latest `npm test`: 60 passed, 0 failed; tests use Node's built-in runner and mock external calls | Add the required screenshot of final test output; panel should run it live |
| 5. REST API | Complete locally | `/api` resource routes, validation/error middleware, endpoint tables in README and API docs, success/400/404 tests | Demonstrate endpoints in Postman/Thunder Client during presentation |
| 6. External API | Implemented, live reachability unverified | Nominatim geocoding and OSRM routes have timeout/error handling, caching and mocked tests; Nominatim calls are paced at one per second | Team can verify live reachability before the presentation; no external call was made for this audit |
| 7. Payments | Sandbox-only behavior enforced; provider evidence partial | Checkout requires `XENDIT_MODE=sandbox` and an `xnd_development_` key; checkout is labeled test mode; webhook verifies its configured callback token and amount when supplied | Configure team-owned sandbox credentials, complete a sandbox transaction, and capture the requested proof |
| 8. AI comparison | Incomplete by design | In-app Compare page and six image assets exist; placeholder baseline is explicitly labeled reconstructed | Supply authentic untouched generated baseline, prompt/tool/date, same-size screenshots and test results for both versions |
| 9. Optional design tools | Optional | No extra paid tooling required | None |
| 10. Architecture page | Updated for deployed service | `/architecture` serves [architecture.html](architecture.html); shows the Render URL, verified health response, application layers, runtime flows and ephemeral SQLite caveat | Recheck availability and update status if hosting or persistence changes |
| 11. GitHub collaboration | Team action required | Repository remote and feature branch exist | Ensure every member's own account has contributor commits and a reviewed PR; verify collaborator access and README identities |
| 12. README | Present, team details incomplete | All 16 requested headings appear in order; endpoint, topic, environment, seed, test, AI and architecture documentation included | Confirm member usernames/AI disclosure and add missing screenshots and payment proof |
| 13. Deployment | Excluded from this task | `render.yaml` is present, but no live URL is claimed | Deploy and test separately when the team is ready |
| 14. Presentation/Q&A | Guide present; rehearsal is team action | [PRESENTATION_GUIDE.md](PRESENTATION_GUIDE.md) | Rehearse timed demo and whole-system Q&A without AI |
| 15–16. Rubric and references | Course guidance | No additional application feature is specified beyond the requirements above | Use the rubric and tutorials to prepare the defense |

Known team-owned README details remain marked `TODO`; they were not guessed or fabricated.

