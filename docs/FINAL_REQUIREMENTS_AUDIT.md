# Final Requirements Audit

| No. | Instructor Requirement | Status | Evidence | Remaining Action |
|---|---|---|---|---|
| 1 | Project identity and team | PASS | README and source title | Confirm GitHub usernames |
| 2 | Node 22, Express, SQLite | PASS | `package.json`, `src/server.js`, `src/db/database.js` | None locally |
| 3 | Authentication and roles | PASS | JWT/bcrypt/auth middleware | External account security review remains optional |
| 4 | Public admin registration prevention | PASS | Public registration forces customer role; tests pass | None |
| 5 | REST endpoints and JSON errors | PASS | `src/app.js`, API documentation | Expand live Postman collection if requested |
| 6 | Database counts | PASS | 80 users: 20 each; 24+ records in main tables | None |
| 7 | Node built-in tests | PASS | 23 tests passed, 0 failed | Add screenshot evidence only |
| 8 | Nominatim/OSRM integration | PARTIAL | Mocked tests and timeout handling; live calls not verified | Internet-dependent live verification |
| 9 | Leaflet frontend | PARTIAL | Leaflet asset included | Capture delivery map and verified coordinates |
| 10 | Payment test integration | PARTIAL | Online status/list endpoints, Xendit invoice code, webhook signature, duplicate and amount checks | Xendit sandbox credentials and one verified live sandbox transaction |
| 11 | Architecture page | PASS | `/architecture`, `/architecture/`, [docs/architecture.html](architecture.html) | None |
| 12 | AI Slop comparison | PASS | Reconstructed baseline and six actual browser screenshots in `docs/screenshots/ai-comparison/` | Preserve disclosure that the baseline is reconstructed |
| 13 | README and technical docs | PASS | 16-section README and docs folder | Confirm GitHub usernames/live URL |
| 14 | Presentation guide | PASS | [docs/PRESENTATION_GUIDE.md](PRESENTATION_GUIDE.md) | Practice live demo |
| 15 | Git ignore and cleanup | PASS | `.gitignore`; generated files removed from Git index | User should review/commit cleanup |
| 16 | Deployment | BLOCKED | `npm start` and health endpoint verified locally | Hosting credentials, persistent volume and live URL |
| 17 | GitHub collaboration | BLOCKED | Existing branches/history preserved | Personal accounts, collaborator invites and PRs |
| 18 | Sandbox live payment | BLOCKED | Real Xendit API request code and mockable tests; no live credentials | Xendit sandbox credentials and verified transaction |

