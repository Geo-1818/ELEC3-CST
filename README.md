# Fish Supplier Order and Delivery Tracker

CS-07 case study for ELEC3. Live URL: `https://replace-with-deployment.example` (deployment pending).

## 2. Problem statement, objectives and users

The system coordinates seafood purchasing and fulfillment among administrators, suppliers, customers and delivery personnel. Objectives are to maintain stock, place decimal-kilogram orders, assign deliveries, track status history, show balances and integrate test-mode payments.

## 3. Features and screenshots

- Role dashboards and JWT login/register routing
- Searchable kilogram-based seafood catalog and cart
- Transactional orders, status history and rider assignment
- Inventory adjustments and supplier ownership rules
- Payment references, balances and timing-safe Xendit webhooks
- Daily reports and CSV export
- Nominatim, OSRM, and Leaflet delivery location

Screenshot placeholders are in [docs/screenshots/README.md](docs/screenshots/README.md). Desktop and phone screenshots still need to be captured.

## 4. Tech stack

| Technology | Version |
|---|---|
| Node.js | 22+ |
| Express | 5.1.0 |
| node:sqlite | Built into Node.js 22 |
| bcryptjs | 3.0.2 |
| jsonwebtoken | 9.0.2 |
| helmet | 8.1.0 |
| cors | 2.8.5 |
| Leaflet | 1.9.4 browser CDN |

## 5. Architecture

See [docs/architecture.html](docs/architecture.html) or `/architecture`.

```text
Users -> HTTPS/JSON -> Frontend -> Express routes/middleware/controllers/services
                                      -> SQLite
                                      -> Nominatim / OSRM / Xendit test mode
```

## 6. Course topics map

| Topic | Exact file and function |
|---|---|
| Variables/data types/operators/conditionals/loops/arrays/objects | [src/services/orderService.js](src/services/orderService.js), `validateOrderItems`, `calculateOrderTotals` |
| Functions and arrow functions | [src/app.js](src/app.js), `createApp`; [src/services/externalService.js](src/services/externalService.js), arrow callbacks |
| Callback fs.appendFile | [src/middleware/logger.js](src/middleware/logger.js), `requestLogger` |
| EventEmitter listener | [src/services/auditService.js](src/services/auditService.js), `orderEvents` and `order.created` listener |
| Sync vs async | [src/db/database.js](src/db/database.js), `initializeSchema` (synchronous); [src/services/externalService.js](src/services/externalService.js), `geocodeAddress` (async) |
| Promises .then/.catch/.finally | [src/services/externalService.js](src/services/externalService.js), `fetchJson` |
| Async/await | [src/services/paymentService.js](src/services/paymentService.js), `createXenditInvoice` |
| Error handling throw/try/catch/finally | [src/utils/errors.js](src/utils/errors.js), `HttpError`; [src/middleware/error.js](src/middleware/error.js), `errorHandler` |
| ES Modules | [package.json](package.json), `"type": "module"` |
| npm scripts | [package.json](package.json), `start`, `dev`, `seed`, `test`, `compare` |
| Built-in modules fs, path, events, crypto, url | [src/middleware/logger.js](src/middleware/logger.js), [src/db/seed.js](src/db/seed.js), [src/services/auditService.js](src/services/auditService.js), [src/app.js](src/app.js) |
| HTTP methods and REST | [src/app.js](src/app.js), `createApp` |
| Middleware built-in/custom/third-party/error | [src/app.js](src/app.js), `createApp`; [src/middleware/auth.js](src/middleware/auth.js), [src/middleware/error.js](src/middleware/error.js) |
| Git and GitHub | Repository history and [`.gitignore`](.gitignore) |

## 7. RESTful API

| Method | Path | Description | Request body | Sample success | Role |
|---|---|---|---|---|---|
| GET | `/api/health` | Health check | None | `{"status":"ok","service":"fish-supplier-tracker"}` | Public |
| POST | `/api/auth/register` | Register | `{name,email,password,role,phone,address}` | 201 `{token,user}` | Public |
| POST | `/api/auth/login` | Login | `{email,password}` | 200 `{token,user}` | Public |
| POST | `/api/auth/logout` | Logout | None | 200 `{message}` | Authenticated |
| GET | `/api/auth/me` | Current user | None | 200 `{user}` | Authenticated |
| GET | `/api/users` | List users | None | 200 user array | Admin |
| PUT | `/api/users/:id` | Update user/profile | `{name,phone,address,role,active}` | 200 user | Admin |
| DELETE | `/api/users/:id` | Deactivate user | None | 204 | Admin |
| GET | `/api/suppliers` | List suppliers | None | 200 supplier array | Authenticated |
| GET | `/api/categories` | List categories | None | 200 category array | Authenticated |
| POST | `/api/categories` | Create category | `{name,description}` | 201 category | Admin |
| GET | `/api/products` | Search/catalog | Optional `supplierId` query | 200 product array | Public |
| GET | `/api/products/:id` | Product detail | None | 200 product | Public |
| POST | `/api/products` | Create product | `{supplierId,categoryId,name,description,unit,price,quantity,lowStockThreshold}` | 201 product | Admin/Supplier |
| PUT | `/api/products/:id` | Update product | `{name,description,unit,price,categoryId}` | 200 product | Owner Supplier/Admin |
| DELETE | `/api/products/:id` | Deactivate product | None | 204 | Owner Supplier/Admin |
| GET | `/api/inventory` | Inventory list | None | 200 inventory array | Admin/Supplier |
| POST | `/api/inventory/:productId/adjust` | Adjust decimal/kg stock | `{quantity,type,note}` | 200 inventory row | Owner Supplier/Admin |
| GET | `/api/inventory/:productId/transactions` | Inventory history | None | 200 transaction array | Admin/Supplier |
| POST | `/api/orders` | Create order | `{items:[{productId,quantity}],deliveryAddress,deliveryFee}` | 201 order | Customer |
| GET | `/api/orders` | Role-filtered orders | None | 200 order array | Authenticated |
| GET | `/api/orders/:id` | Order detail/history/payment/delivery | None | 200 order object | Owner/Role |
| PATCH | `/api/orders/:id/status` | Change order status | `{status,rejectionReason}` | 200 order | Role allowed |
| DELETE | `/api/orders/:id` | Delete eligible order | None | 204 | Customer/Admin |
| GET | `/api/deliveries` | Role-filtered deliveries | None | 200 delivery array | Admin/Supplier/Delivery |
| PATCH | `/api/deliveries/:orderId/assign` | Assign rider | `{personnelId}` | 200 delivery | Admin/Supplier |
| PATCH | `/api/deliveries/:orderId/status` | Update rider status/history | `{status}` | 200 delivery | Admin/Supplier/Assigned rider |
| GET | `/api/payments` | List payments and balances | None | 200 payment array | Admin/Supplier |
| GET | `/api/payments/balances` | Vendor total ordered, paid and outstanding | None | 200 balance array | Admin/Supplier |
| POST | `/api/payments/:orderId/request` | Create Xendit or TEST/DEMO payment | None | 201 payment checkout | Customer/Admin |
| POST | `/api/payments/webhook` | Xendit callback | Xendit event JSON | 200 `{received,reference,status}` | Provider |
| GET | `/api/reports/daily?date=YYYY-MM-DD` | Daily summary | None | 200 report object | Admin/Supplier |
| GET | `/api/reports/daily.csv?date=YYYY-MM-DD` | Download daily CSV | None | text/csv | Admin/Supplier |
| GET | `/api/reports/summary` | Overall summary | None | 200 summary | Admin/Supplier |
| GET | `/api/external/geocode?address=...` | Geocode address | None | 200 coordinates | Authenticated |
| POST | `/api/external/route` | Calculate route | `{from:{latitude,longitude},to:{latitude,longitude}}` | 200 route | Authenticated |

Every mutation uses validation and the error shape `{ "error": "...", "code": "..." }`.

## 8. External APIs and payments

- Nominatim public geocoding has a 1 request/second queue, 15-minute cache, timeout and friendly errors.
- OSRM public routing has a 5-second timeout, cache and friendly errors.
- Xendit is test-mode only. Set `XENDIT_SECRET_KEY` and `XENDIT_WEBHOOK_TOKEN`.
- Local payment simulation is authenticated admin-only and disabled with a real Xendit key. UI and API label it TEST / DEMO.
- The webhook requires `x-callback-token` and uses `crypto.timingSafeEqual`.

## 9. Installation and run

```bash
npm install
cp .env.example .env
npm run seed
npm start
npm run dev
npm test
npm run compare
```

## 10. Environment variables

| Variable | .env.example value | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `JWT_SECRET` | `replace-with-a-long-random-secret` | JWT signing secret |
| `JWT_EXPIRES_IN` | `8h` | Token lifetime |
| `DATABASE_PATH` | `./data/fish-tracker.db` | SQLite file |
| `XENDIT_SECRET_KEY` | empty | Optional test-mode key |
| `XENDIT_WEBHOOK_TOKEN` | empty | Callback token |

## 11. Database setup and sample data

ERD: users/suppliers/categories/products/inventory/order_items/deliveries/payments. The seed is rerunnable and clears/reseeds fictional Pangasinan data.

Run `npm run seed`. Password: `TestPass123!`.

| Table/role | Seeded records |
|---|---:|
| Admin | 20 |
| Supplier | 20 |
| Customer | 20 |
| Delivery | 20 |
| Suppliers/categories | 20 each |
| Products/inventory | 24 each |
| Orders/order items/deliveries/payments | 24 each |
| Inventory transactions/notifications/audit logs | 24 each |

Test accounts: `admin1@fish.test`, `supplier1@fish.test`, `customer1@fish.test`, `delivery1@fish.test`.

## 12. Testing

Run `npm test`. Output is saved to [docs/test-results.txt](docs/test-results.txt). Coverage is provided by positive, negative and boundary tests plus API and provider mocks; no external internet call is used.

## 13. Deployment

Deploy to Render, Railway, Koyeb or another supported Node host with start command `npm start`. Set environment variables from `.env.example`. The line live URL and deployment configuration remain intentionally pending.

## 14. AI slop comparison

The isolated baseline is [ai-slop/order-payment.js](ai-slop/order-payment.js), with an unmounted [ai-slop/ui/index.html](ai-slop/ui/index.html). The comparison page is `/compare` and [docs/compare.html](docs/compare.html). Tests are in [test/slop-comparison.test.js](test/slop-comparison.test.js); results are in [docs/slop-vs-engineered-results.txt](docs/slop-vs-engineered-results.txt).

| Area | Slop baseline | Engineered version |
|---|---|---|
| code structure | One prompt function | Routes/controllers/services/middleware/database |
| readability | Minimal | Descriptive modules and named functions |
| validation | None | Reusable validation middleware and stock checks |
| error handling | None | HttpError and centralized JSON error middleware |
| security | Hard-coded secret; trusts amount | JWT, bcrypt, environment secrets, timing-safe token |
| accessibility | No labels/focus semantics | Labels, focus styles, semantic controls |
| responsiveness | No designed breakpoints | 360px, 768px, 1280px CSS breakpoints |
| performance | No cache/throttle | External cache, expiry and Nominatim throttle |
| tests | None | Node unit/API/provider/slop comparison tests |
| documentation | None | README, architecture, API and course topic map |

## 15. AI usage disclosure

GitHub Copilot/Copilot SDK in VS Code was used for repository analysis, implementation, test creation and documentation. All generated changes were reviewed and executed through the local Node test and seed commands.

## 16. Contributors

| Name | GitHub username | Role |
|---|---|---|
| Ian Geofrey Patricio Sangalang | Add GitHub username | Group Leader / Lead Backend Developer |
| Heart Cabreza Laroya | Add GitHub username | Frontend Developer |
