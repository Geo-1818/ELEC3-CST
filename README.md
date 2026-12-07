# Fish Supplier Order and Delivery Tracker

CS-07 backend and dashboard for the ELEC3 Node.js case study. Live URL: `https://replace-with-deployment.example` (deployment pending).

## 1. Problem statement, objectives and intended users
Fish suppliers, customers and delivery personnel need a reliable way to place orders, maintain seafood stock, assign deliveries and record payments. The system centralizes this workflow for administrators, suppliers, customers and delivery personnel.

## 2. Features
- JWT registration, login and role-based authorization
- Supplier, category, product and inventory management
- Transactional multi-item orders and status transitions
- Delivery assignment and route/distance support
- Test-mode payment checkout and signed webhook handling
- Nominatim geocoding and OSRM route calculations
- Architecture page and responsive dashboard

## 3. Tech stack
- Node.js 22+ and Express 5, ES Modules
- Built-in `node:sqlite` database
- bcryptjs password hashing, jsonwebtoken authentication
- cors and helmet middleware
- Node.js built-in `node:test` and `node:assert`
- HTML, CSS and JavaScript frontend

## 4. System architecture
- Architecture: [docs/architecture.html](docs/architecture.html) and deployed `/architecture/architecture.html`
- Overview: Users -> hosting/frontend -> Express middleware/routes/services -> SQLite -> Nominatim/OSRM/Xendit test provider

## 5. Course topics map
| Topic | Working location |
|---|---|
| Variables, types, operators, conditionals, loops, arrays, objects | `src/services/orderService.js`, `src/app.js` |
| Functions and methods | `src/services/orderService.js` and `src/services/externalService.js` |
| Callback functions | `src/middleware/logger.js` (`appendFile` callback), `.map/.filter` callbacks |
| Sync vs async | `node:sqlite` sync helpers; Express routes and external `fetch` calls are async |
| Promises and async/await | `src/services/externalService.js`; `.then/.catch/.finally` chain in `fetchJson` |
| Error handling | `src/utils/errors.js`, `src/middleware/error.js`, async `try/catch` |
| ES Modules/CommonJS awareness | `"type": "module"` and imports throughout |
| npm and package scripts | `package.json` |
| Built-in modules | `node:sqlite`, `node:fs`, `node:path`, `node:crypto`, `node:test` |
| Web server and REST | `src/app.js`, `src/server.js` |
| Middleware | `src/middleware/auth.js`, `src/middleware/logger.js`, `src/middleware/error.js` |
| Git and GitHub | Repository branch and pull-request workflow |

## 6. RESTful API
| Method | Path | Description | Request body | Response | Role |
|---|---|---|---|---|---|
| GET | `/api/health` | Health check | None | `{status,service}` | Public |
| POST | `/api/auth/register` | Create account | `{name,email,password,role,phone,address}` | 201 token and user | Public |
| POST | `/api/auth/login` | Start session | `{email,password}` | Token and user | Public |
| POST | `/api/auth/logout` | End session | None | Success message | Authenticated |
| GET | `/api/auth/me` | Current user | None | User | Authenticated |
| GET | `/api/users` | List users | None | User array | Admin |
| PUT | `/api/users/:id` | Edit user | `{name,phone,address,role,active}` | User | Admin |
| DELETE | `/api/users/:id` | Deactivate user | None | 204 | Admin |
| GET | `/api/suppliers` | List suppliers | None | Supplier array | Authenticated |
| GET/POST | `/api/categories` | List/create categories | `{name,description}` | Category array or 201 category | Admin for POST |
| GET | `/api/products` | List products | Optional `supplierId` | Product array | Public |
| GET | `/api/products/:id` | Product detail | None | Product | Public |
| POST/PUT/DELETE | `/api/products` and `/api/products/:id` | Create/edit/deactivate product | Product fields | 201, product or 204 | Admin/Supplier |
| GET | `/api/inventory` | Stock and low-stock view | None | Inventory array | Admin/Supplier |
| POST | `/api/inventory/:productId/adjust` | Adjust stock | `{quantity,type,note}` | Inventory | Admin/Supplier |
| GET | `/api/inventory/:productId/transactions` | Stock history | None | Transactions | Admin/Supplier |
| POST | `/api/orders` | Create multi-item order | `{items:[{productId,quantity}],deliveryAddress,deliveryFee}` | 201 order | Customer |
| GET | `/api/orders` | Role-filtered order history | None | Order array | Authenticated |
| GET | `/api/orders/:id` | Order with items | None | Order | Authorized |
| PATCH | `/api/orders/:id/status` | Transition status | `{status,rejectionReason}` | Order | By role |
| DELETE | `/api/orders/:id` | Delete eligible order | None | 204 | Customer/Admin |
| GET | `/api/deliveries` | List deliveries | None | Delivery array | Authenticated |
| PATCH | `/api/deliveries/:orderId/assign` | Assign personnel | `{personnelId}` | Delivery | Admin/Supplier |
| GET | `/api/payments` | List payments | None | Payment array | Admin/Supplier |
| POST | `/api/payments/:orderId/request` | Create test payment reference | None | Checkout details | Customer/Admin |
| POST | `/api/payments/webhook` | Receive test provider event | `{reference,status}` | Received event | Provider |
| GET | `/api/reports/summary` | Counts and delivered revenue | None | Summary | Admin/Supplier |
| GET | `/api/external/geocode?address=...` | Geocode address | None | Coordinates | Authenticated |
| POST | `/api/external/route` | Calculate route | `{from:{latitude,longitude},to:{latitude,longitude}}` | Distance/time | Authenticated |

Errors use JSON `{ "error": "Human-readable message", "code": "..." }`. Common status codes: 200, 201, 204, 400, 401, 403, 404 and 500.

## 7. External APIs and payments
- [Nominatim](https://nominatim.org/) geocodes delivery addresses; keyless, 5-second timeout, friendly errors and cache.
- [OSRM](https://project-osrm.org/) calculates road distance and estimated minutes; keyless, 5-second timeout and cache.
- Xendit integration is prepared in test/sandbox mode. No real money or card data is accepted. Set `XENDIT_SECRET_KEY` and `XENDIT_WEBHOOK_TOKEN`; `/api/payments/test-checkout/:reference` is the visible local simulation.

## 8. Installation and run
```bash
npm install
npm run seed
npm start
npm run dev
npm test
```
`npm start` runs `prestart` (`npm install`) and launches `src/server.js`. `npm run dev` enables Node watch mode and loads `.env`.

## 9. Environment variables
| Variable | Purpose |
|---|---|
| `PORT` | HTTP port; defaults to 3000 |
| `JWT_SECRET` | Signs session tokens |
| `JWT_EXPIRES_IN` | Token lifetime |
| `DATABASE_PATH` | SQLite database path |
| `XENDIT_SECRET_KEY` | Optional provider key |
| `XENDIT_WEBHOOK_TOKEN` | Verifies configured webhook deliveries |

## 10. Database setup and sample data
ERD summary: users -> suppliers/products/inventory; users -> orders -> order_items/payments/deliveries; products -> inventory transactions.

Run `npm run seed`. Password for every sample account: `TestPass123!`.

| Role/table | Records |
|---|---:|
| Admin users | 20 |
| Supplier users/supplier records | 20 |
| Customer users | 20 |
| Delivery users | 20 |
| Categories | 20 |
| Products and inventory | 24 each |
| Inventory transactions | 24 |
| Orders, order items, deliveries, payments | 24 each |
| Notifications, audit logs | 24 each |

Panel test accounts: `admin1@fish.test`, `supplier1@fish.test`, `customer1@fish.test`, `delivery1@fish.test`.

## 11. Testing
Run `npm test`. Tests cover positive, negative and boundary order logic, status transitions, API success/400/404 responses and mocked resolved/rejected external API calls.

## 12. Deployment
Deploy to Render, Railway, Koyeb or another supported Node host with start command `npm start`. Set every environment variable from `.env.example`. The SQLite database is seeded automatically if empty.

## 13. AI Slop vs engineered comparison
Documentation placeholder is included for presentation screenshots. The final system uses a simple accessible layout, server validation, loading/error states and responsive cards rather than an accepted one-prompt output.

| Area | Slop baseline | Engineered version |
|---|---|---|
| Structure | Placeholder | Route/service/middleware/database separation |
| Validation | None | Server-side role, quantity and stock validation |
| Error handling | Generic | Consistent JSON and status codes |
| Security | Hard-coded risks | JWT, bcrypt, helmet, environment secrets |
| Responsiveness | Broken breakpoints | Mobile grid and media query |
| Tests | Missing | Node built-in API, business and mock tests |

## 14. AI usage disclosure
This implementation was assisted with GitHub Copilot/Copilot SDK for initial project scaffolding, backend organization and documentation. Generated code was reviewed and tested locally.

## 15. Screenshots
Add final desktop/mobile screenshots and payment/seed/test proof here before presentation.

## 16. Contributors
| Name | GitHub username | Role |
|---|---|---|
| Ian Geofrey Patricio Sangalang | Add GitHub username | Group Leader / Lead Backend Developer |
| Heart Cabreza Laroya | Add GitHub username | Frontend Developer |
