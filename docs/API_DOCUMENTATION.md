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
| GET | `/api/orders/:id` | Order, payment, delivery, status history, and proof details | None | 200 order detail | Authorized |
| PATCH | `/api/orders/:id/status` | Admin confirms pending with one active Supplier selection per fulfillment group; supplier advances assigned groups confirmed → preparing → ready | `{status:"confirmed",supplierAssignments:[{sourceSupplierId,supplierId}]}` or `{status,rejectionReason,remarks}` | 200 order | Admin/Supplier (action-scoped) |
| GET | `/api/orders/cancellation-requests` | List pending customer cancellation requests | None | 200 request array | Admin |
| POST | `/api/orders/:id/cancellation-request` | Request cancellation with a reason | `{reason}` | 201 request | Owning Customer |
| PATCH | `/api/orders/:id/cancellation-request` | Approve or reject a pending cancellation; approval does not alter payment status | `{decision:"approved"|"rejected",remarks?}` | 200 decision and order | Admin |
| POST | `/api/orders/:id/receipt-confirmation` | Customer confirms receipt or reports not received | `{received:true}` or `{received:false}` | 200 confirmation result | Owning Customer |
| DELETE | `/api/orders/:id` | Delete eligible order | None | 204 | Admin |
| GET | `/api/deliveries` | List deliveries | None | 200 array | Authenticated |
| GET | `/api/deliveries/available-personnel` | List active delivery personnel without an active assignment | None | 200 personnel array | Admin |
| PATCH | `/api/deliveries/:orderId/assign` | Assign a rider to an order ready for dispatch | `{personnelId}` | 200 delivery; order moves to assigned | Admin |
| PATCH | `/api/deliveries/:orderId/status` | Assigned rider confirms pickup (`in_transit`) or requests receipt confirmation (`awaiting_receipt_confirmation`) | `{status}` | 200 delivery and order status | Assigned Delivery |
| POST | `/api/payments/:orderId/cash-collection` | Record cash received after the assigned rider hands off a cash-on-delivery order; order status remains unchanged | `{}` | 200 payment status `paid` | Assigned Delivery |
| POST | `/api/deliveries/:orderId/proof` | Upload a delivery photo data URL or proof description and optional remarks | `{proof,remarks}` | 201 submitted | Assigned Delivery |
| POST | `/api/deliveries/:orderId/verify` | Verify an available delivery proof and mark the order delivered | `{}` | 200 verification result | Admin |
| GET | `/api/notifications` | List the signed-in user's recent notifications and unread count | None | 200 `{unreadCount,notifications}` | Authenticated |
| PATCH | `/api/notifications/:id/read` | Mark the signed-in user's notification as read | None | 204 | Owner |
| GET | `/api/payments` | Payment monitoring records including customer, method, status, reference, and payment date | None | 200 array | Admin |
| GET | `/api/payments/online/status` | Read provider integration status | None | 200 status | Admin |
| GET | `/api/payments/online` | Paginate online payment records | `page`, `limit` | 200 `{records,pagination}` | Admin |
| GET | `/api/payments/verifications/pending` | List pending payment proof reviews | None | 200 verification array | Admin |
| POST | `/api/payments/:orderId/proof` | Submit payment proof for review | `{proof}` (text or JPEG/PNG/WebP data URL) | 201 verification request | Owning Customer |
| POST | `/api/payments/:orderId/verify` | Approve/reject submitted proof; sets payment to `paid`/`failed` without changing order status | `{decision:"approved"|"rejected",remarks?}` | 200 payment status | Admin |
| POST | `/api/payments/:orderId/refund` | Record a successfully processed external refund | `{refundReference}` | 200 `refunded` payment | Admin |
| POST | `/api/payments/:orderId/request` | Create or return an online Xendit sandbox invoice | Optional `{paymentChannel}`: `GCASH`, `PAYMAYA`, `CREDIT_CARD`, or `BANK_TRANSFER` | 201 checkout (`testMode: true`) | Customer/Admin |
| POST | `/api/payments/webhook` | Provider webhook | Provider event JSON | 200 received | Signature/token |
| GET | `/api/reports/summary` | Summary report | None | 200 summary | Admin/Supplier |
| GET | `/api/reports/orders.csv` | Download and save a role-scoped order report | None | 200 `text/csv` attachment | Admin/Supplier |
| GET | `/api/external/geocode` | Geocode address | `address` query | 200 coordinates | Authenticated |
| POST | `/api/external/route` | Calculate route | `{from,to}` | 200 distance/time | Authenticated |

Order statuses progress in this order: `pending` → `confirmed` → `preparing` → `ready` → `assigned` → `in_transit` → `awaiting_receipt_confirmation` → `delivered`. The status history records the actor, role, timestamp, and optional remarks. Customers may only complete the final transition through receipt confirmation; admins may do so through proof verification. Admins and the relevant supplier, customer, and assigned rider receive persisted notifications for status changes. Successful order creation sends each product-owning supplier a deduplicated `New Order Received` notification with only that supplier's ordered product names and quantities. Before confirming, Admin must select an active Supplier for every product-owner fulfillment group; the assignment is persisted independently from the product's supplier relationship. Confirmation then sends a separate `Order Confirmed` notification to each selected supplier with only its assigned items. Mixed-supplier carts remain one customer order with separate supplier fulfillment records. Each assigned supplier sees and advances only its assigned items; the parent order becomes `preparing` when the first fulfillment starts and `ready` only after every fulfillment is ready, so Admin dispatch assignment remains gated on the full order.

Payment status is independent of order status and is `pending`, `paid`, `failed`, `expired` (provider-reported), or `refunded`. Customers may submit payment proof for admin review; payment verification and recording a refund never change delivery/order progress. Assigned delivery personnel may record cash collection after the handoff on a cash-on-delivery order. Refund processing is external to this application: the admin endpoint records a refund reference only after successful processing. Customers can request cancellation of an eligible order; an admin decision records its reason and timestamp, restores inventory on approval, and does not change payment status.
