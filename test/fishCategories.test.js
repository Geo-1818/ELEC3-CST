import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, initializeSchema } from "../src/db/database.js";

test("legacy seeded fish categories migrate to realistic habitat categories", () => {
  const db = openDatabase(":memory:");
  try {
    initializeSchema(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM categories").get().count, 0);
    const userId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
      .run("Supplier", "supplier@test.local", "hash", "supplier").lastInsertRowid);
    const supplierId = Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
      .run(userId, "Supplier Fish").lastInsertRowid);
    const insertCategory = db.prepare("INSERT INTO categories (name,description) VALUES (?,?)");
    const legacyCategoryIds = [
      Number(insertCategory.run("Fish Category 1", "Placeholder").lastInsertRowid),
      Number(insertCategory.run("Fish Category 2", "Placeholder").lastInsertRowid),
      Number(insertCategory.run("Fish Category 3", "Placeholder").lastInsertRowid)
    ];
    const insertProduct = db.prepare("INSERT INTO products (supplier_id,category_id,name,description,price) VALUES (?,?,?,?,?)");
    const seededProductIds = [
      Number(insertProduct.run(supplierId, legacyCategoryIds[0], "Bangus 1", "Fictional sample seafood product 1", 100).lastInsertRowid),
      Number(insertProduct.run(supplierId, legacyCategoryIds[1], "Tilapia 2", "Fictional sample seafood product 2", 100).lastInsertRowid),
      Number(insertProduct.run(supplierId, legacyCategoryIds[2], "Galunggong 3", "Fictional sample seafood product 3", 100).lastInsertRowid)
    ];
    const customCategoryId = Number(insertCategory.run("Custom Fish", "Supplier-defined category").lastInsertRowid);
    const customProductId = Number(insertProduct.run(supplierId, customCategoryId, "Bangus Special", "Supplier-defined product", 100).lastInsertRowid);

    initializeSchema(db);

    const getCategoryName = db.prepare("SELECT c.name FROM products p JOIN categories c ON c.id=p.category_id WHERE p.id=?");
    assert.deepEqual(seededProductIds.map((id) => getCategoryName.get(id).name), [
      "Brackishwater Fish",
      "Freshwater Fish",
      "Saltwater Fish"
    ]);
    assert.equal(getCategoryName.get(customProductId).name, "Custom Fish");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM categories WHERE name LIKE 'Fish Category %'").get().count, 0);
  } finally {
    db.close();
  }
});
