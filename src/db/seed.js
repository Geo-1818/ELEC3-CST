import bcrypt from "bcryptjs";
import { openDatabase, initializeSchema, runTransaction } from "./database.js";
import { fishCategoryDefinitions, fishCategoryForProduct } from "../utils/fishCategories.js";

const db = openDatabase();
initializeSchema(db);

if (process.env.SEED_RESET !== "1" && db.prepare("SELECT COUNT(*) AS count FROM users").get().count > 0) {
  console.log("Seed skipped: database already contains users. Set SEED_RESET=1 to replace seeded data.");
  db.close();
} else {
const clear = () => runTransaction(db, () => {
  db.exec(`
    DELETE FROM audit_logs;
    DELETE FROM notifications;
    DELETE FROM payments;
    DELETE FROM deliveries;
    DELETE FROM order_items;
    DELETE FROM orders;
    DELETE FROM inventory_transactions;
    DELETE FROM inventory;
    DELETE FROM harvest_records;
    DELETE FROM products;
    DELETE FROM suppliers;
    DELETE FROM categories;
    DELETE FROM users;
  `);
});
if (process.env.SEED_RESET === "1") clear();

const passwordHash = bcrypt.hashSync("TestPass123!", 10);
const insertUser = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)");
const insertSupplier = db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone,rating) VALUES (?,?,?,?,?)");
const insertCategory = db.prepare("INSERT INTO categories (name,description) VALUES (?,?)");
const insertProduct = db.prepare("INSERT INTO products (supplier_id,category_id,name,description,unit,price,low_stock_threshold) VALUES (?,?,?,?,?,?,?)");
const insertInventory = db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,?)");

const seed = () => runTransaction(db, () => {
  for (let i = 1; i <= 20; i++) {
    insertUser.run(`Admin ${i}`, `admin${i}@fish.test`, passwordHash, "admin", `0917${String(1000000 + i).slice(-7)}`, `Fictional Admin Road ${i}, Pangasinan`);
  }

  const supplierIds = [];
  for (let i = 1; i <= 20; i++) {
    const user = insertUser.run(`Supplier ${i}`, `supplier${i}@fish.test`, passwordHash, "supplier", `0918${String(1000000 + i).slice(-7)}`, `Fictional Wharf ${i}, Pangasinan`);
    const supplier = insertSupplier.run(Number(user.lastInsertRowid), `Blue Current Seafood ${i}`, `Fish Port ${i}, Dagupan City`, `0918${String(2000000 + i).slice(-7)}`, 4 + (i % 10) / 10);
    supplierIds.push(Number(supplier.lastInsertRowid));
  }

  for (let i = 1; i <= 20; i++) {
    insertUser.run(`Customer ${i}`, `customer${i}@fish.test`, passwordHash, "customer", `0919${String(1000000 + i).slice(-7)}`, `Fictional Market Street ${i}, Dagupan City`);
  }
  for (let i = 1; i <= 20; i++) {
    insertUser.run(`Delivery Personnel ${i}`, `delivery${i}@fish.test`, passwordHash, "delivery", `0920${String(1000000 + i).slice(-7)}`, `Fictional Depot ${i}, Pangasinan`);
  }

  const categories = [
    ...fishCategoryDefinitions,
    ["Shellfish", "Crabs, shrimp and mollusks"],
    ["Crustaceans", "Crabs, shrimp and other crustaceans"],
    ["Smoked Fish", "Smoked and dried fish products"],
    ["Processed Seafood", "Fillets and other prepared seafood"]
  ];
  const categoryIds = new Map(categories.map(([name, description]) => [
    name,
    Number(insertCategory.run(name, description).lastInsertRowid)
  ]));
  const fishNames = ["Bangus", "Tilapia", "Galunggong", "Tamban", "Dalagang Bukid", "Hasang"];

  for (let i = 1; i <= 24; i++) {
    const supplierId = supplierIds[(i - 1) % supplierIds.length];
    const fishName = fishNames[(i - 1) % fishNames.length];
    const categoryId = categoryIds.get(fishCategoryForProduct(fishName));
    const product = insertProduct.run(
      supplierId,
      categoryId,
      `${fishName} ${i}`,
      `Fictional sample seafood product ${i}`,
      i % 3 === 0 ? "pack" : "kg",
      120 + i * 7,
      5 + (i % 5)
    );
    insertInventory.run(Number(product.lastInsertRowid), 30 + i * 3);
  }

  const customerIds = db.prepare("SELECT id FROM users WHERE role='customer'").all().map((row) => row.id);
  const insertOrder = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address,subtotal,delivery_fee,total) VALUES (?,?,?,?,?,?,?)");
  const insertItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
  const insertDelivery = db.prepare("INSERT INTO deliveries (order_id,personnel_id,status,distance_km,estimated_minutes) VALUES (?,?,?,?,?)");
  const insertPayment = db.prepare("INSERT INTO payments (order_id,provider,provider_reference,amount,currency,status) VALUES (?,?,?,?,?,?)");
  const deliveryIds = db.prepare("SELECT id FROM users WHERE role='delivery'").all().map((row) => row.id);
  const productRows = db.prepare("SELECT id, supplier_id, price FROM products").all();

  const insertHarvest = db.prepare(
    "INSERT INTO harvest_records (product_id,harvest_date,quantity,catch_difficulty,market_price) VALUES (?,?,?,?,?)"
  );
  const now = new Date();
  for (let productIndex = 0; productIndex < productRows.length; productIndex++) {
    const product = productRows[productIndex];
    for (let monthOffset = 11; monthOffset >= 0; monthOffset--) {
      const date = new Date(now.getFullYear(), now.getMonth() - monthOffset, 15);
      const month = date.getMonth() + 1;
      const difficulty = month >= 5 && month <= 10
        ? 4 + ((productIndex + monthOffset) % 2)
        : 2 + ((productIndex + monthOffset) % 2);
      const quantity = 25 + ((productIndex * 7 + monthOffset * 3) % 45);
      const marketPrice = Number(product.price) * (1 + (difficulty - 2) * 0.06);
      insertHarvest.run(
        product.id,
        `${date.getFullYear()}-${String(month).padStart(2, "0")}-15`,
        quantity,
        difficulty,
        Number(marketPrice.toFixed(2))
      );
    }
  }

  for (let i = 1; i <= 24; i++) {
    const product = productRows[(i - 1) % productRows.length];
    const quantity = 1 + (i % 4);
    const subtotal = Number((quantity * product.price).toFixed(2));
    const fee = i % 2 === 0 ? 80 : 60;
    const order = insertOrder.run(customerIds[(i - 1) % customerIds.length], product.supplier_id, i % 5 === 0 ? "delivered" : "pending", `Fictional Delivery Address ${i}, Dagupan City`, subtotal, fee, subtotal + fee);
    const orderId = Number(order.lastInsertRowid);
    insertItem.run(orderId, product.id, quantity, product.price, subtotal);
    insertDelivery.run(orderId, i % 5 === 0 ? deliveryIds[(i - 1) % deliveryIds.length] : null, i % 5 === 0 ? "delivered" : "pending", 2 + (i % 8), 15 + i);
    insertPayment.run(orderId, "xendit", `SIM-TEST-${String(i).padStart(6, "0")}`, subtotal + fee, "PHP", i % 5 === 0 ? "paid" : "pending");
  }

  const insertTransaction = db.prepare(
    "INSERT INTO inventory_transactions (product_id,user_id,type,quantity,previous_quantity,resulting_quantity,note) VALUES (?,?,?,?,?,?,?)"
  );
  const adminId = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get().id;
  for (let i = 1; i <= 24; i++) {
    const product = productRows[(i - 1) % productRows.length];
    const quantity = 5 + (i % 10);
    insertTransaction.run(product.id, adminId, "IN", quantity, 20 + i, 20 + i + quantity, "Fictional stock replenishment");
  }

  const notification = db.prepare("INSERT INTO notifications (user_id,title,message) VALUES (?,?,?)");
  const audit = db.prepare("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details) VALUES (?,?,?,?,?)");
  for (let i = 1; i <= 24; i++) {
    notification.run(customerIds[(i - 1) % customerIds.length], "Seed notification", `Fictional order status update ${i}`);
    audit.run(adminId, "SEED", "system", i, "Fictional seed record");
  }
});

seed();
console.log("Seed complete: 80 users, 20+ records in each main table.");
db.close();
}
