# Fish Supplier Order and Delivery Tracker

FishTrack is a Node.js/Express system for managing seafood products, vendor orders, deliveries and test-mode payments for ELEC3 CS-07. Live URL: pending manual deployment.

## 2. Problem statement, objectives and intended users
Text-message seafood ordering causes wrong quantities, unclear payments and difficult delivery coordination. FishTrack provides a centralized role-based workflow for administrators, suppliers, market vendors and delivery riders.

## 3. Features
- JWT authentication and role-based authorization
- Customer, supplier, admin and delivery dashboards
- Product, category and inventory management
- Multi-item order creation and status transitions
- Delivery assignment and tracking
- Test payment requests, payment history and balances
- Nominatim geocoding and OSRM route calculations
- Notifications, reports and audit records
- `/architecture` and `/compare` documentation pages

Screenshots: capture after local presentation setup and place in `docs/screenshots/ai-comparison/`.

## 4. Tech stack
- Node.js 22+ and Express 5
- JavaScript ES Modules
- Node.js `node:sqlite`
- bcryptjs and jsonwebtoken
- HTML, CSS and vanilla JavaScript
- Helmet and CORS
- Node.js built-in test runner
- Nominatim, OSRM and Leaflet

## 5. System architecture and diagram
Architecture page: [docs/architecture.html](docs/architecture.html). Routes: `/architecture` and `/architecture/`.

Users → HTTPS frontend → Express middleware/routes/services → SQLite; backend also calls Nominatim, OSRM and the payment provider.

## 6. Course topics map
See [docs/COURSE_TOPICS_MAP.md](docs/COURSE_TOPICS_MAP.md). Topics include variables, functions, arrays, callbacks, promises, async/await, ES Modules, npm, fs/path/crypto, HTTP/REST, middleware and Git/GitHub.

## 7. RESTful API endpoint table
See [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md). Core endpoints cover auth, users, suppliers, categories, products, inventory, orders, deliveries, payments, reports and external APIs.

## 8. External APIs and payment integration
- Nominatim: https://nominatim.org/ — geocoding, keyless, timeout/caching/error handling.
- OSRM: https://project-osrm.org/ — route distance, keyless, timeout/caching/error handling.
- Leaflet: https://leafletjs.com/ — delivery map display; CDN asset loading.
- Xendit test/sandbox: https://www.xendit.co/ — no live transaction or card processing is claimed. Configure `XENDIT_SECRET_KEY` and `XENDIT_WEBHOOK_TOKEN`.

## 9. Installation and run instructions
```bash
npm install
npm run seed
npm start
npm run dev
npm test
```
Run `npm install` once after cloning the project. `npm start` runs `src/server.js` and opens `http://localhost:<PORT>` in the default browser during local interactive runs. `npm run dev` uses Node watch mode and `.env`.

## 10. Environment variables
Copy `.env.example` to `.env` and set:
- `PORT`
- `JWT_SECRET`
- `JWT_EXPIRES_IN`
- `DATABASE_PATH`
- `XENDIT_SECRET_KEY`
- `XENDIT_WEBHOOK_TOKEN`
- `XENDIT_MODE=sandbox`
- `APP_BASE_URL`
- `SEED_RESET` only when intentionally replacing demo seed data

## 11. Database setup and sample data
Run `npm run seed`; use `SEED_RESET=1 npm run seed` only to explicitly replace demo records. The database is SQLite and persists only on a persistent host volume.

Verified counts are in [docs/DATABASE_VERIFICATION.md](docs/DATABASE_VERIFICATION.md). Roles and all main tables contain at least 20 records.

Test accounts use password `TestPass123!`:
- `admin1@fish.test`
- `supplier1@fish.test`
- `customer1@fish.test`
- `delivery1@fish.test`

## 12. Testing
Run `npm test`. Actual result: 23 passed and 0 failed. Details: [docs/TESTING.md](docs/TESTING.md), [docs/test-results.txt](docs/test-results.txt).

## 13. Deployment
Recommended platform: Render or another Node-compatible host. Start command: `npm start`; set environment variables; attach a persistent disk or use a hosted persistent SQLite-compatible database. Render free-tier and storage persistence must be confirmed manually. No live URL or deployment status is claimed.

## 14. AI Slop vs engineered comparison
The historical unreviewed AI output was unavailable, so [ai-slop/](ai-slop/) contains a transparent reconstructed baseline. `/compare` presents the ten required comparison categories. It is not the production UI or a deployable baseline.

## 15. AI usage disclosure
GitHub Copilot/Copilot SDK was used to inspect, implement, test and document this existing project. Generated changes were reviewed and verified locally. No external AI service or live payment service is falsely represented as verified.

## 16. Contributors
| Name | GitHub username | Contribution |
|---|---|---|
| Ian Geofrey Patricio Sangalang | Placeholder — confirm username | Group leader / backend architecture, database, authentication, API, security |
| Heart Cabreza Laroya | Placeholder — confirm username | Frontend, dashboards, responsive interface |
| Estifanie Gallego Fernando | Placeholder — confirm username | QA, testing, validation and documentation evidence |

