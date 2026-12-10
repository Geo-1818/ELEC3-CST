# Database Verification

Verified by running the seed script with `SEED_RESET=1` against an isolated temporary SQLite database; the existing local database was not changed.

| Role/Table | Count |
|---|---:|
| Administrators | 20 |
| Suppliers | 20 |
| Customers | 20 |
| Delivery riders | 20 |
| Suppliers table | 20 |
| Categories | 7 |
| Products | 24 |
| Inventory | 24 |
| Inventory transactions | 24 |
| Orders | 24 |
| Order items | 24 |
| Deliveries | 24 |
| Payments | 24 |
| Notifications | 24 |
| Audit logs | 24 |

Test password: `TestPass123!`

- Admin: `admin1@fish.test`
- Supplier: `supplier1@fish.test`
- Customer: `customer1@fish.test`
- Delivery: `delivery1@fish.test`

Seeding is idempotent without reset. Use `SEED_RESET=1 npm run seed` to replace seeded demonstration data after backing up the database.

