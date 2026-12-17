# API Documentation

Base URL: `/api`. Errors use `{ "error": "...", "code": "..." }`.

Online invoice creation is sandbox-only. It requires `XENDIT_MODE=sandbox` and a Xendit development-mode secret key (`xnd_development_` prefix); production keys are rejected. Successful checkout responses are marked `testMode: true`.

| Method | Endpoint | Description | Request Body | Success | Required Role |
|---|---|---|---|---|---|
| GET | `/api/health` | Service health | None | 200 `{status,service}` | Public |
| POST | `/api/auth/register` | Public customer registration | `{name,email,password,phone,address}` | 201 token/user | Public |
| POST | `/api/auth/login` | Start session | `{email,password}` | 200 token/user | Public |
| POST | `/api/auth/logout` | End session | None | 200 message | Authenticated |
| GET | `/api/auth/me` | Current user | None | 200 user | Authenticated |
| GET | `/api/notifications` | List the signed-in user's recent notifications and unread count | Optional `limit` (1–100) | 200 `{notifications,unreadCount}` | Authenticated |
| PATCH | `/api/notifications/:id/read` | Mark one owned notification as read | None | 200 `{id,read}` | Authenticated |
| PATCH | `/api/notifications/read-all` | Mark all of the signed-in user's notifications as read | None | 200 `{updated}` | Authenticated |
| GET | `/api/users` | List users | None | 200 array | Admin |
| POST | `/api/users` | Administratively create any authorized role | `{name,email,password,role,phone,address}` | 201 user | Admin |
| PUT | `/api/users/:id` | Update user | `{name,phone,address,role,active}` | 200 user | Admin |
| DELETE | `/api/users/:id` | Deactivate user | None | 204 | Admin |
| GET | `/api/suppliers` | List suppliers | None | 200 array | Authenticated |
| GET | `/api/categories` | List categories | None | 200 array | Authenticated |
| POST | `/api/categories` | Create category | `{name,description}` | 201 category | Admin |
| GET | `/api/products` | List active products | Optional `supplierId` | 200 array | Public |
| GET | `/api/products/:id` | Product detail | None | 200 product | Public |
| POST | `/api/products` | Create product and inventory | `{supplierId,categoryId,name,description,unit,price,lowStockThreshold,quantity}` | 201 product | Admin/Supplier |
| PUT | `/api/products/:id` | Update product | Product fields | 200 product | Admin/Supplier |
| DELETE | `/api/products/:id` | Deactivate product | None | 204 | Admin/Supplier |
| GET | `/api/inventory` | Inventory and low-stock view | None | 200 array | Admin/Supplier |
| POST | `/api/inventory/:productId/adjust` | Adjust stock | `{quantity,type,note}` | 200 inventory | Admin/Supplier |
| GET | `/api/inventory/:productId/transactions` | Stock history | None | 200 array | Admin/Supplier |
| POST | `/api/orders` | Create order and deduct the purchased quantity from inventory | `{items,deliveryAddress,deliveryFee,paymentMethod}` (`paymentMethod`: `cash_on_delivery` or `online`; defaults to `online`) | 201 order | Customer |
| GET | `/api/orders` | Role-filtered orders | None | 200 array | Authenticated |
| GET | `/api/orders/:id` | Order detail | None | 200 order with items | Authorized |
| PATCH | `/api/orders/:id/status` | Admin confirms pending orders; suppliers advance confirmed orders through preparing to ready | `{status,rejectionReason}` | 200 order | Admin/Supplier |
| DELETE | `/api/orders/:id` | Delete eligible order | None | 204 | Admin |
| GET | `/api/deliveries` | List deliveries | None | 200 array | Authenticated |
| GET | `/api/deliveries/available-personnel` | List active delivery personnel without an active assignment | None | 200 personnel array | Admin |
| PATCH | `/api/deliveries/:orderId/assign` | Assign a rider to an order ready for dispatch | `{personnelId}` | 200 delivery; order moves to assigned | Admin |
| PATCH | `/api/deliveries/:orderId/status` | Assigned riders advance delivery; owning customer may confirm receipt as delivered | `{status}` | 200 delivery | Assigned Delivery/owning Customer (delivered confirmation only) |
| GET | `/api/payments` | List payments | None | 200 array | Admin |
| GET | `/api/payments/online/status` | Read provider integration status | None | 200 status | Admin |
| GET | `/api/payments/online` | Paginate online payment records | `page`, `limit` | 200 `{records,pagination}` | Admin |
| POST | `/api/payments/:orderId/request` | Create or return an online Xendit sandbox invoice | Optional `{paymentChannel}`: `GCASH`, `PAYMAYA`, `CREDIT_CARD`, or `BANK_TRANSFER` | 201 checkout (`testMode: true`) | Customer/Admin |
| POST | `/api/payments/webhook` | Provider webhook | Provider event JSON | 200 received | Signature/token |
| GET | `/api/reports/summary` | Summary report | None | 200 summary | Admin/Supplier |
| GET | `/api/reports/fish-price-outlook` | Price trend and 30-day estimate for active fish listings, using delivered order prices from the prior 60 days and an optional high-tide scenario uplift (0–50%, defaults to 10%; not live tide data) | Optional `highTideUplift` query | 200 `{highTideUplift,forecastWindowDays,historyWindowDays,products}` | Admin/Supplier |
| GET | `/api/reports/orders.csv` | Download and save a role-scoped order report | None | 200 `text/csv` attachment | Admin/Supplier |
| GET | `/api/external/geocode` | Geocode address | `address` query | 200 coordinates | Authenticated |
| POST | `/api/external/route` | Calculate route | `{from,to}` | 200 distance/time | Authenticated |

