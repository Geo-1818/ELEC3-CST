# 1. FishTrack — Fish Supplier Order and Delivery Tracker

FishTrack (ELEC3 CS-07) is an Express and SQLite application for managing fish supplier orders, inventory, delivery, and sandbox payment workflows.

**Live URL:** [https://elec3-cst.onrender.com/](https://elec3-cst.onrender.com/) (Render; health endpoint verified on December 11, 2026).

## 2. Problem statement, objectives, and intended users

Fish orders coordinated through scattered calls and messages are difficult to track consistently. Customers may not know whether an order is accepted, suppliers need a clear view of stock and demand, and delivery riders need assignment and status details.

**Objectives**

- Centralize fish products, inventory, orders, delivery status, and payment records.
- Validate orders and stock changes on the server.
- Give each user role access to the operations it needs.
- Demonstrate course topics through working application code and tests.

**Intended users:** administrators manage the operation; suppliers manage products and fulfill orders; customers browse and place orders; delivery riders view their assigned deliveries and update delivery progress.

## 3. Features

- Customer registration and login with JWT authentication and role-based authorization.
- Supplier, category, product, inventory, and inventory-transaction management.
- Fish products are grouped into freshwater, brackishwater, and saltwater categories.
- Validated customer orders, role-scoped order lists, idempotency keys, and the sequential, role-authorized order status workflow, including receipt confirmation and admin proof verification.
- Customer cancellation requests with admin approval/rejection, cancellation history, inventory restoration, and payment status kept unchanged.
- Stock is deducted when an order is placed and returned if it is cancelled or rejected; supplier stock screens auto-refresh every three seconds.
- Admin order confirmation and rider assignment, supplier preparation/readiness updates, and rider delivery tracking.
- Admins can create supplier and delivery rider accounts from the Create Accounts page.
- Customer checkout with cash on delivery or online payment through a Xendit-hosted checkout (for example, GCash, Maya, or card when enabled).
- Catalog Buy Now lets customers set fish quantity and shipping fee and place a cash-on-delivery order to their saved address.
- Xendit invoice requests and verified payment webhooks, configured for sandbox use.
- Nominatim geocoding, OSRM route distance estimates, and Leaflet map display.
- Persistent participant notifications, timestamped order status history, delivery proof records, and summary/CSV reports.
- Independent payment status tracking (`pending`, `paid`, `failed`, `refunded`), customer-submitted proof, admin verification, and external refund recording.
- Assigned delivery personnel can record cash-on-delivery collection after handoff; the payment update is audited and does not change order delivery status.
- Responsive web interface, architecture page, and AI-comparison page.

Existing engineered-interface captures:

![FishTrack desktop dashboard](docs/screenshots/ai-comparison/engineered-desktop.png)

![FishTrack phone layout](docs/screenshots/ai-comparison/engineered-mobile.png)

The before/after comparison images are listed in [the comparison page](public/compare.html); the current before images are disclosed placeholders, not authentic unreviewed AI output. Genuine AI baseline screenshots, prompt/tool disclosure, and baseline test results remain to be supplied by the team.

## 4. Tech stack

- Node.js 22+ (required minimum: 22.5.0), JavaScript ES Modules, Express 5.
- `node:sqlite` (`DatabaseSync`) for the local SQLite database.
- `bcryptjs`, `jsonwebtoken`, Helmet, and CORS.
- Nominatim and OSRM for external geocoding and route calculations.
- Leaflet for browser map display; OpenStreetMap tiles.
- Xendit invoice API in sandbox/test mode.
- Node's built-in `node:test` and `node:assert/strict`.
- Render web service deployment configuration.
- HTML, CSS, and browser JavaScript for the frontend.

## 5. System architecture

The running application serves the architecture page at [`/architecture`](https://elec3-cst.onrender.com/architecture) (or locally at `http://localhost:3000/architecture`); the source document is [docs/architecture.html](docs/architecture.html).

```mermaid
flowchart LR
  Browser[Browser: HTML, CSS, public/app.js] -->|HTTP and JSON| Middleware[Express middleware]
  Middleware --> Routers[Resource routers]
  Routers --> Controllers[Resource controllers]
  Controllers --> Services[Order, external, and payment services]
  Controllers --> SQLite[(node:sqlite database)]
  Services -->|Geocoding| Nominatim[Nominatim]
  Services -->|Route calculation| OSRM[OSRM]
  Services -->|Sandbox invoices| Xendit[Xendit]
```

## 6. Course topics map

| Topic | File | Function |
|---|---|---|
| Variables, constants, types, and operators | `src/utils/orderCalculations.js` | `calculateOrderTotals` |
| Conditionals and loops | `src/db/seed.js` | `seed` |
| Arrays | `src/controllers/ordersController.js` | `create` (`map`, `forEach`, `Set`) |
| Objects | `src/controllers/paymentsController.js` | `webhook` (status map and response objects) |
| Functions and return values | `src/services/orderService.js` | `validateOrderItems`, `transitionOrder` |
| Arrow functions | `src/controllers/productsController.js` | Resource controller handlers |
| Built-in array, object, and string methods | `src/controllers/reportsController.js` | `ordersCsv` (`map`, `Object.entries`, `replaceAll`, `join`) |
| Array callbacks | `src/controllers/ordersController.js` | `create` (`map` and `forEach` callbacks) |
| Node callback API | `src/middleware/logger.js` | `requestLogger` (`fs.appendFile` callback) |
| Event handlers and EventEmitter | `src/events/orderEvents.js` | `orderEvents` listener for `order:statusChanged` |
| Synchronous vs. asynchronous I/O | `src/db/database.js`, `src/services/externalService.js`, `src/controllers/reportsController.js` | `openDatabase`, `fetchJson`, `ordersCsv` |
| Promises: `then`, `catch`, and `finally` | `src/services/externalService.js` | `fetchJson` |
| `async`/`await` | `src/services/externalService.js` | `geocodeAddress`, `calculateRoute` |
| `throw` and `try`/`catch`/`finally` | `src/services/orderService.js`, `public/app.js` | `validateOrderItems`, `submitOrder` |
| Error middleware | `src/middleware/error.js` | `errorHandler` |
| ES Modules and CommonJS awareness | `package.json`, `src/app.js`, and modules under `src/` | `"type": "module"` selects `import` / `export`; this app intentionally does not use CommonJS `require` |
| npm and `package.json` | `package.json` | `start`, `dev`, `seed`, `test`, `test:slop` scripts |
| Filesystem APIs | `src/middleware/logger.js`, `src/controllers/reportsController.js` | `requestLogger`, `ordersCsv` |
| `path` module | `src/db/database.js`, `src/middleware/logger.js` | `openDatabase`, `requestLogger` |
| `events` module | `src/events/orderEvents.js` | `orderEvents` |
| `crypto` module | `src/middleware/auth.js`, `src/services/paymentService.js` | `getJwtSecret`, `createXenditInvoice` |
| HTTP methods, REST, and JSON | `src/routes/` | Resource router declarations |
| Middleware types | `src/middleware/auth.js`, `src/middleware/logger.js`, `src/middleware/error.js` | `authenticate`, `authorize`, `requestLogger`, `errorHandler` |
| Git and GitHub | `.git/config` | Git remote and repository history (workflow metadata, not application code) |

`calculateOrderTotals` in `src/utils/` is the small pure synchronous helper. `node:sqlite` is used synchronously for this small local-file case study; network requests and CSV file writes use asynchronous I/O.

## 7. RESTful API

Base URL: `/api`. Unless noted as public, API requests require `Authorization: Bearer <JWT>`. Error JSON has the shape `{"error":"...","code":"..."}`. Samples below are valid JSON examples matching the response format; field values are illustrative rather than production evidence. CSV is shown as CSV.

| Method | Path | Description | Request body | Sample response | Role |
|---|---|---|---|---|---|
| GET | `/api/health` | Service health | — | `{"status":"ok","service":"fish-supplier-tracker"}` | Public |
| POST | `/api/auth/register` | Register a customer | `{"name":"Kai","email":"kai@example.test","password":"Password123"}` | `{"token":"<JWT>","user":{"id":21,"name":"Kai","email":"kai@example.test","role":"customer"}}` | Public |
| POST | `/api/auth/login` | Sign in | `{"email":"customer1@fish.test","password":"TestPass123!"}` | `{"token":"<JWT>","user":{"id":41,"name":"Customer 1","email":"customer1@fish.test","role":"customer"}}` | Public |
| POST | `/api/auth/logout` | End client session | — | `{"message":"Logged out successfully"}` | Authenticated |
| GET | `/api/auth/me` | Current user profile | — | `{"user":{"id":41,"name":"Customer 1","email":"customer1@fish.test","role":"customer","phone":"0919...","address":"Fictional Market Street 1, Dagupan City"}}` | Authenticated |
| GET | `/api/users` | List users | — | `[{"id":1,"name":"Admin 1","email":"admin1@fish.test","role":"admin","phone":"0917...","address":"Fictional Admin Road 1, Pangasinan","active":1,"created_at":"2026-01-01 00:00:00"}]` | Admin |
| POST | `/api/users` | Create a user (supplier profiles accept `businessName`) | `{"name":"Rider","email":"rider@example.test","password":"Password123","role":"delivery"}` or `{"name":"Supplier","email":"supplier@example.test","password":"Password123","role":"supplier","businessName":"North Shore Seafood"}` | `{"id":81,"name":"Rider","email":"rider@example.test","role":"delivery","phone":null,"address":null,"active":1}` | Admin |
| PUT | `/api/users/:id` | Update a user | `{"name":"Updated Rider","active":1}` | `{"id":81,"name":"Updated Rider","email":"rider@example.test","role":"delivery","phone":null,"address":null,"active":1}` | Admin |
| DELETE | `/api/users/:id` | Deactivate a user | — | Empty body, `204` | Admin |
| GET | `/api/suppliers` | List suppliers | — | `[{"id":1,"user_id":21,"business_name":"Blue Current Seafood 1","address":"Fish Port 1, Dagupan City","phone":"0918...","rating":4.1,"active":1,"name":"Supplier 1","email":"supplier1@fish.test"}]` | Authenticated |
| GET | `/api/categories` | List categories | — | `[{"id":1,"name":"Freshwater Fish","description":"Fish species primarily associated with freshwater habitats."}]` | Authenticated |
| POST | `/api/categories` | Create a category | `{"name":"Specialty Fish","description":"Fresh catch"}` | `{"id":21,"name":"Specialty Fish","description":"Fresh catch"}` | Admin |
| GET | `/api/products` | List active products; optional `supplierId` filter | Query: `?supplierId=1` | `[{"id":1,"supplier_id":1,"category_id":2,"name":"Bangus 1","description":"Fictional sample seafood product 1","unit":"kg","price":127,"low_stock_threshold":6,"active":1,"category_name":"Brackishwater Fish","quantity":33}]` | Public |
| GET | `/api/products/:id` | Product detail | — | `{"id":1,"supplier_id":1,"category_id":2,"name":"Bangus 1","description":"Fictional sample seafood product 1","unit":"kg","price":127,"low_stock_threshold":6,"active":1,"category_name":"Brackishwater Fish","quantity":33}` | Public |
| POST | `/api/products` | Create product, stock, and initial transaction | `{"supplierId":1,"categoryId":1,"name":"Fresh Catch","price":180,"quantity":4}` | `{"id":25,"supplier_id":1,"category_id":1,"name":"Fresh Catch","description":null,"unit":"kg","price":180,"low_stock_threshold":10,"active":1,"quantity":4}` | Admin/Supplier |
| PUT | `/api/products/:id` | Update product fields | `{"price":190,"name":"Updated Catch"}` | `{"id":1,"supplier_id":1,"category_id":1,"name":"Updated Catch","description":"Fictional sample seafood product 1","unit":"kg","price":190,"low_stock_threshold":6,"active":1,"quantity":33}` | Admin/Supplier |
| DELETE | `/api/products/:id` | Deactivate product | — | Empty body, `204` | Admin/Supplier |
| GET | `/api/inventory` | Inventory and low-stock view | — | `[{"id":1,"name":"Bangus 1","low_stock_threshold":6,"quantity":33,"updated_at":"2026-01-01 00:00:00","low_stock":0}]` | Admin/Supplier |
| POST | `/api/inventory/:productId/adjust` | Adjust stock | `{"quantity":5,"type":"IN","note":"Restock"}` | `{"id":1,"product_id":1,"quantity":38,"updated_at":"2026-01-01 00:00:00"}` | Admin/Supplier |
| GET | `/api/inventory/:productId/transactions` | Stock transaction history | — | `[{"id":1,"product_id":1,"user_id":1,"type":"IN","quantity":5,"previous_quantity":33,"resulting_quantity":38,"note":"Restock","created_at":"2026-01-01 00:00:00"}]` | Admin/Supplier |
| POST | `/api/orders` | Create an order | `{"items":[{"productId":1,"quantity":1}],"deliveryAddress":"Dagupan City","deliveryFee":60,"paymentMethod":"cash_on_delivery"}` (`paymentMethod` may be `cash_on_delivery` or `online`; defaults to `online`) | `{"id":25,"customer_id":41,"supplier_id":1,"status":"pending","delivery_address":"Dagupan City","latitude":null,"longitude":null,"subtotal":127,"delivery_fee":60,"total":187,"rejection_reason":null,"created_at":"<timestamp>","updated_at":"<timestamp>"}` | Customer |
| GET | `/api/orders` | Role-filtered orders with delivery status | — | `[{"id":1,"customer_id":41,"supplier_id":1,"status":"pending","delivery_status":"pending","delivery_address":"Fictional Delivery Address 1, Dagupan City","latitude":null,"longitude":null,"subtotal":254,"delivery_fee":60,"total":314,"rejection_reason":null,"created_at":"<timestamp>","updated_at":"<timestamp>"}]` | Authenticated |
| GET | `/api/orders/:id` | Order, payment, delivery, history, and proof details | — | Order detail with `history` and `proofs` arrays | Authorized |
| PATCH | `/api/orders/:id/status` | Admin confirms pending orders after selecting an active Supplier for every fulfillment group; supplier advances assigned groups confirmed → preparing → ready | `{"status":"confirmed","supplierAssignments":[{"sourceSupplierId":1,"supplierId":5}]}`, `{"status":"preparing"}`, or `{"status":"ready"}` | Updated order | Admin/Supplier (action-scoped) |
| GET | `/api/orders/cancellation-requests` | List pending cancellation requests | — | Request array | Admin |
| POST | `/api/orders/:id/cancellation-request` | Customer requests cancellation with a reason | `{"reason":"Ordered by mistake"}` | 201 cancellation request | Owning Customer |
| PATCH | `/api/orders/:id/cancellation-request` | Admin approves or rejects request | `{"decision":"approved","remarks":"..."}` | Decision and updated order | Admin |
| POST | `/api/orders/:id/receipt-confirmation` | Customer confirms receipt or reports items not received | `{"received":true}` or `{"received":false}` | Confirmation result | Owning Customer |
| DELETE | `/api/orders/:id` | Delete eligible pending, rejected, or cancelled order | — | Empty body, `204` | Admin |
| GET | `/api/deliveries` | List role-scoped deliveries | — | `[{"id":1,"order_id":1,"personnel_id":null,"status":"pending","distance_km":3,"estimated_minutes":16,"assigned_at":null,"delivered_at":null,"delivery_address":"Fictional Delivery Address 1, Dagupan City","order_status":"pending"}]` | Authenticated |
| GET | `/api/deliveries/available-personnel` | List active riders without an active assignment | — | `[{"id":61,"name":"Delivery Personnel 1","phone":"0920..."}]` | Admin |
| PATCH | `/api/deliveries/:orderId/assign` | Assign delivery personnel to an order ready for dispatch | `{"personnelId":61}` | Assigned delivery; order status becomes `assigned` | Admin |
| PATCH | `/api/deliveries/:orderId/status` | Assigned rider confirms pickup or requests customer receipt confirmation | `{"status":"in_transit"}` or `{"status":"awaiting_receipt_confirmation"}` | Updated delivery and order status | Assigned Delivery |
| POST | `/api/payments/:orderId/cash-collection` | Assigned rider records cash collected after handoff; order status remains independent | `{}` | Payment status becomes `paid` | Assigned Delivery |
| POST | `/api/deliveries/:orderId/proof` | Submit a delivery photo data URL or proof description | `{"proof":"...","remarks":"..."}` | 201 submitted | Assigned Delivery |
| POST | `/api/deliveries/:orderId/verify` | Admin verifies submitted proof and completes delivery | `{}` | Verification result | Admin |
| GET | `/api/notifications` | List notifications and unread count for the signed-in user | — | `{unreadCount,notifications}` | Authenticated |
| PATCH | `/api/notifications/:id/read` | Mark own notification as read | — | Empty body, `204` | Notification owner |
| GET | `/api/payments/online/status` | Xendit configuration status | — | `{"provider":"Xendit","integrationStatus":"not_configured","mode":"sandbox","configured":false,"webhookConfigured":false}` | Admin |
| GET | `/api/payments/online` | Paginate payment records | Query: `?page=1&limit=10` | `{"records":[{"id":1,"order_id":1,"provider":"xendit","provider_reference":"SIM-TEST-000001","amount":568,"currency":"PHP","status":"pending","checkout_url":null,"created_at":"2026-01-01 00:00:00","updated_at":"2026-01-01 00:00:00"}],"pagination":{"page":1,"limit":10,"total":24,"totalPages":3}}` | Admin |
| GET | `/api/payments` | Payment monitoring records including customer, method, status, reference, and date | — | Payment record array | Admin |
| GET | `/api/payments/verifications/pending` | List submitted payment proofs awaiting review | — | Verification request array | Admin |
| POST | `/api/payments/:orderId/proof` | Customer submits payment proof (text or supported image data URL) | `{"proof":"..."}` | 201 verification request | Owning Customer |
| POST | `/api/payments/:orderId/verify` | Admin approves/rejects payment proof; order status remains independent | `{"decision":"approved","remarks":"..."}` | Payment status | Admin |
| POST | `/api/payments/:orderId/refund` | Record an externally processed refund | `{"refundReference":"..."}` | Payment marked `refunded` | Admin |
| POST | `/api/payments/:orderId/request` | Create or return the order's Xendit sandbox invoice | — | `{"reference":"FISH-1-abc123","providerReference":"FISH-1-abc123","amount":568,"currency":"PHP","status":"pending","checkoutUrl":"https://checkout.example.test/invoice","testMode":true}` | Admin/owning Customer |
| POST | `/api/payments/webhook` | Verify and process provider payment status | `{"reference":"SIM-TEST-000001","status":"paid","amount":568}`; header `x-callback-token` | `{"received":true,"reference":"SIM-TEST-000001","status":"paid"}` | Provider token |
| GET | `/api/reports/summary` | Summary counts and delivered revenue | — | `{"productCount":24,"orderCount":24,"deliveredRevenue":5000,"lowStockCount":0}` | Admin/Supplier |
| GET | `/api/reports/orders.csv` | Download and save a role-scoped order CSV | — | `id,customer_id,supplier_id,status,delivery_address,subtotal,delivery_fee,total,created_at` | Admin/Supplier |
| GET | `/api/external/geocode` | Geocode an address | Query: `?address=Dagupan%20City` | `{"latitude":16.043,"longitude":120.3333,"displayName":"Dagupan City, Pangasinan"}` | Authenticated |
| POST | `/api/external/route` | Calculate route distance and time | `{"from":{"latitude":16.04,"longitude":120.33},"to":{"latitude":16.05,"longitude":120.34}}` | `{"distanceKm":3.2,"estimatedMinutes":12}` | Authenticated |

Order statuses progress sequentially: `pending` → `confirmed` → `preparing` → `ready` → `assigned` → `in_transit` → `awaiting_receipt_confirmation` → `delivered`. Status history records the actor and timestamp. Delivery personnel may submit proof; only an admin may verify it as an alternative to customer receipt confirmation.

## 8. External APIs and payment proof

| Service | Link | Purpose | API key needed |
|---|---|---|---|
| Nominatim | [nominatim.org](https://nominatim.org/) | Address lookup to coordinates, with cached results and requests paced at no more than one per second | No key configured |
| OSRM | [project-osrm.org](https://project-osrm.org/) | Route distance and estimated duration | No key configured |
| Leaflet | [leafletjs.com](https://leafletjs.com/) | Display delivery location and map tiles in the browser | No key for the Leaflet library; tile service terms apply |
| Xendit | [xendit.co](https://www.xendit.co/) | Create invoices and process test-mode payment callbacks | Xendit secret key and webhook token required |

Set `XENDIT_MODE=sandbox` and use a Xendit development-mode secret key only. FishTrack refuses invoice creation unless the mode is `sandbox` and the key has Xendit's `xnd_development_` prefix. Checkout UI and API responses label payments as test mode; no real money should be processed. An invoice request calls Xendit's invoice API; payment status may be updated by a verified webhook or admin proof review. Payment status (`pending`, `paid`, `failed`, provider-reported `expired`, `refunded`) is separate from order/delivery status. Assigned delivery personnel can record cash-on-delivery collection after handoff. Refund processing is not integrated: the admin endpoint records a reference only after the external refund has succeeded. Do not use real card or secret values in screenshots. The app does not claim that a real checkout was completed until the team supplies evidence.

### Payment proof

- Pay button: `TODO(team): add screenshot of the pay button`
- Xendit test checkout: `TODO(team): add screenshot of the Xendit test checkout`
- Paid record with reference number: `TODO(team): add screenshot of the paid record and reference`
- API response: `TODO(team): add redacted screenshot or response capture`

## 9. Installation and run

```sh
git clone https://github.com/Geo-1818/ELEC3-CST.git
cd ELEC3-CST
npm start
npm run dev
npm run seed
npm test
npm run test:slop
```

`npm start` runs the `prestart` dependency installation and then starts the server. `npm run dev` uses Node watch mode and reads `.env`; create it locally from `.env.example`. The server also creates tables and seeds demonstration data automatically when the database contains no users. `npm run seed` is idempotent unless `SEED_RESET=1` is deliberately set.

## 10. Environment variables

This table matches [.env.example](.env.example). Keep `.env` local; never commit secrets.

| Variable | Example/default in `.env.example` | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port; the server uses the host-provided `PORT` when deployed. |
| `JWT_SECRET` | *(blank)* | Secret used to sign and verify JWTs; required in production. |
| `JWT_EXPIRES_IN` | `8h` | JWT lifetime. |
| `DATABASE_PATH` | `./data/fish-tracker.db` | SQLite database file path. |
| `XENDIT_SECRET_KEY` | *(blank)* | Xendit development-mode API secret only; production keys are rejected. Keep private. |
| `XENDIT_WEBHOOK_TOKEN` | *(blank)* | Token used to verify payment callbacks; keep private. |
| `XENDIT_MODE` | `sandbox` | Payment provider mode. |
| `APP_BASE_URL` | `http://localhost:3000` | Base URL used for invoice redirects. |
| `SEED_RESET` | *(blank)* | Set to `1` only when intentionally replacing seed data. |

## 11. Database setup and sample data

`npm run seed` initializes the schema and sample data. The seed is idempotent when users already exist; `SEED_RESET=1 npm run seed` replaces the seeded data and should only be used after backing up any needed database.

### Entity relationships

```mermaid
erDiagram
  USERS {
    INTEGER id PK
    TEXT name
    TEXT email
    TEXT password_hash
    TEXT role
    INTEGER active
  }
  SUPPLIERS {
    INTEGER id PK
    INTEGER user_id FK
    TEXT business_name
    TEXT address
  }
  CATEGORIES {
    INTEGER id PK
    TEXT name
    TEXT description
  }
  PRODUCTS {
    INTEGER id PK
    INTEGER supplier_id FK
    INTEGER category_id FK
    TEXT name
    REAL price
  }
  INVENTORY {
    INTEGER id PK
    INTEGER product_id FK
    INTEGER quantity
  }
  INVENTORY_TRANSACTIONS {
    INTEGER id PK
    INTEGER product_id FK
    INTEGER user_id FK
    TEXT type
    INTEGER quantity
  }
  ORDERS {
    INTEGER id PK
    INTEGER customer_id FK
    INTEGER supplier_id FK
    TEXT status
    REAL total
  }
  ORDER_ITEMS {
    INTEGER id PK
    INTEGER order_id FK
    INTEGER product_id FK
    INTEGER quantity
    REAL subtotal
  }
  DELIVERIES {
    INTEGER id PK
    INTEGER order_id FK
    INTEGER personnel_id FK
    TEXT status
  }
  PAYMENTS {
    INTEGER id PK
    INTEGER order_id FK
    TEXT provider_reference
    REAL amount
    TEXT status
  }
  NOTIFICATIONS {
    INTEGER id PK
    INTEGER user_id FK
    TEXT title
    TEXT message
  }
  AUDIT_LOGS {
    INTEGER id PK
    INTEGER user_id FK
    TEXT action
    TEXT entity_type
  }
  IDEMPOTENCY_REQUESTS {
    TEXT scope_key PK
    INTEGER order_id FK
  }
  USERS ||--o| SUPPLIERS : owns
  USERS ||--o{ ORDERS : places
  SUPPLIERS ||--o{ ORDERS : fulfills
  SUPPLIERS ||--o{ PRODUCTS : lists
  CATEGORIES ||--o{ PRODUCTS : groups
  PRODUCTS ||--|| INVENTORY : has
  PRODUCTS ||--o{ INVENTORY_TRANSACTIONS : records
  USERS ||--o{ INVENTORY_TRANSACTIONS : performs
  ORDERS ||--|{ ORDER_ITEMS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : ordered
  ORDERS ||--o| DELIVERIES : has
  USERS ||--o{ DELIVERIES : assigned
  ORDERS ||--o| PAYMENTS : has
  USERS ||--o{ NOTIFICATIONS : receives
  USERS ||--o{ AUDIT_LOGS : performs
  ORDERS ||--o| IDEMPOTENCY_REQUESTS : identifies
```

### Seed account counts

| User role | Count |
|---|---:|
| Administrators | 20 |
| Suppliers | 20 |
| Customers | 20 |
| Delivery riders | 20 |
| **Total users** | **80** |

### Verified table counts

Counts are from [docs/DATABASE_VERIFICATION.md](docs/DATABASE_VERIFICATION.md), after the documented reset seed.

| Table | Count |
|---|---:|
| Suppliers | 20 |
| Categories | 20 |
| Products | 24 |
| Inventory | 24 |
| Inventory transactions | 24 |
| Orders | 24 |
| Order items | 24 |
| Deliveries | 24 |
| Payments | 24 |
| Notifications | 24 |
| Audit logs | 24 |

### Test login accounts

All four seeded accounts use `TestPass123!`.

| Role | Email |
|---|---|
| Admin | `admin1@fish.test` |
| Supplier | `supplier1@fish.test` |
| Customer | `customer1@fish.test` |
| Delivery rider | `delivery1@fish.test` |

## 12. Testing

Run `npm test` (Node's built-in test runner). The latest verified run has **58 passed, 0 failed**; the captured console output is in [docs/test-results.txt](docs/test-results.txt).

Coverage includes order validation and totals, allowed/invalid transitions, resolved and rejected external-service Promises, Nominatim request pacing, route caching and invalid coordinates, API success/400/404 paths, CSV response and persisted file, order event notifications, payment webhook verification, sandbox-only credential checks, and a mocked Xendit invoice call. Tests use Node's `node:test` and `node:assert/strict`; external calls are mocked.

Test result capture: `TODO(team): add screenshot of the final npm test output`

## 13. Deployment

The application is deployed as a Render Node web service at [https://elec3-cst.onrender.com/](https://elec3-cst.onrender.com/). Its `/api/health` endpoint returned a healthy response when verified on December 11, 2026. The repository includes [render.yaml](render.yaml) for the service configuration.

1. Connect the GitHub repository to Render and create a Blueprint/web service.
2. Confirm Node 22 is selected and use the configured build command `npm install` and start command `npm start`.
3. Configure the generated `JWT_SECRET`; set `APP_BASE_URL` to the deployed service URL.
4. Add `XENDIT_SECRET_KEY` and `XENDIT_WEBHOOK_TOKEN` as private values only when sandbox payment tests are needed.
5. Keep `XENDIT_MODE=sandbox`; never use production payment credentials for the case study.

The server reads `process.env.PORT`, binds to `0.0.0.0`, opens a browser only for an interactive non-production local run, and automatically seeds when the database has no users. A Render free web service can sleep after 15 minutes without inbound traffic. The current [render.yaml](render.yaml) does not configure a persistent disk, so hosted SQLite data is not durable across restarts or redeploys; use persistent storage before relying on hosted records. Availability should be rechecked because a successful health check only confirms that the service was responding at the time.

## 14. AI Slop vs. engineered

The historical unreviewed AI output is not available in the repository. The current `ai-slop/index.html` is a disclosed reconstructed placeholder, not authentic generated output; do not present its screenshots as the required original. See [ai-slop/README.md](ai-slop/README.md) and [public/compare.html](public/compare.html). Replace the before screenshots only after the team creates and records the real unreviewed version.

| Category | Before placeholder | Engineered FishTrack |
|---|---|---|
| Code structure | Reconstructed single-page mock; not authentic output | Express routers, controllers, services, and SQLite modules |
| Readability | Limited labels and no modular intent | Named modules, role-aware UI, and consistent components |
| Validation | Server validation not provided | Server and browser validation |
| Error handling | Failure behavior not provided | Consistent JSON errors and visible UI messages |
| Security | Authentication behavior not provided | bcrypt, JWT, role middleware, and webhook verification |
| Accessibility | Not evaluated | Semantic labels, live status, and keyboard-visible controls |
| Responsiveness | Not evaluated | Responsive shell and mobile navigation |
| Performance | Not evaluated | Prepared SQL and external API caches |
| Tests | Not provided | Node built-in tests for business, API, and external behavior |
| Documentation | Not provided | API, architecture, database, testing, and course-topic documentation |

`npm run test:slop` currently reports **5/10 checks passed**: the engineered version passes all 5 checks; the slop version has 5 failures because the authentic `ai-slop/implementation.mjs` has not been supplied. This is an honest incomplete comparison, not a result attributed to unprovided AI output. Real generated-code performance remains `TODO(team): generate and save the authentic unreviewed implementation`.

## 15. AI usage disclosure

GitHub Copilot (Copilot SDK in VS Code) assisted with code changes and documentation drafting; the project tests were run locally with Node.js. The AI-generated comparison baseline must be produced separately by the team and recorded in `ai-slop/README.md`.

`TODO(team): confirm the AI tools used by all contributors and what each was used for`

## 16. Contributors

| Name | GitHub username | Role |
|---|---|---|
| Ian Geofrey Patricio Sangalang | `TODO(team): confirm GitHub username` | Group lead; backend architecture, database, authentication, API, and security |
| Heart Cabreza Laroya | `TODO(team): confirm GitHub username` | Frontend and responsive application interface |
| Estifanie Gallego Fernando | `TODO(team): confirm GitHub username` | QA, testing, validation, and documentation evidence |
