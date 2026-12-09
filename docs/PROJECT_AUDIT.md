# Project Audit

Audit date: 2026-12-10

| Requirement | Current Status | Problem | Required Fix |
|---|---|---|---|
| Public registration | PASS | Public role escalation existed | Public registration now forces customer role; admin accounts require `/api/users` admin authorization |
| JWT authentication | PASS | Development fallback secret existed | JWT secret now required in production; invalid and expired tokens are rejected |
| Password security | PASS | Existing implementation used bcrypt | Preserve bcrypt hashing and verification |
| Authorization | PASS | Some route coverage needed verification | Role middleware protects protected resources |
| Database | PASS | Seed could reset existing data accidentally | Repeatable seeding skips existing data; explicit `SEED_RESET=1` reset is available |
| Seed sample counts | PASS | Existing database count drift existed | Explicit reset now verifies 20 users per role and 20+ in all main tables |
| REST API | PARTIAL | Complete endpoint coverage varies | Core CRUD/auth/order/delivery/payment/report endpoints implemented; full postman collection not included |
| Unit testing | PASS | Initial test coverage was limited | Node test runner now covers health, auth, roles, security, webhooks and business logic |
| External APIs | PARTIAL | Live internet behavior cannot be guaranteed | Nominatim/OSRM timeouts, error handling and mocked tests are implemented |
| Payment provider | PARTIAL | No real sandbox credentials or verified transaction | Test checkout and webhook verification are implemented; live Xendit remains blocked |
| Deployment | BLOCKED | No hosting credentials or live URL | Deploy manually with a persistent volume/database |
| AI comparison | PARTIAL | Historical AI output unavailable | Reconstructed baseline documented; screenshot evidence pending |
| Architecture | PASS | Initial status labels were incomplete | Architecture page includes real status legend and runtime flows |
| Documentation | PASS | README and technical docs were incomplete | Final technical docs added |

