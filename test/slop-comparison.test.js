import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createOrderAndPayment } from "../ai-slop/order-payment.js";
import { validateOrderItems, calculateOrderTotals } from "../src/services/orderService.js";

test("comparison: slop fails validation while engineered passes", () => {
  assert.equal(createOrderAndPayment({ amount: 1 }).amount, 1);
  assert.throws(() => validateOrderItems([]), /required/);
});

test("comparison: slop trusts browser amount while engineered uses server data", () => {
  const slop = createOrderAndPayment({ amount: -100 });
  assert.equal(slop.amount, -100);
  assert.throws(() => calculateOrderTotals([{ quantity: 1, unitPrice: -1 }], 0), /negative|array|subtotal/i);
});

test("comparison: slop contains hard-coded secret", () => {
  const source = fs.readFileSync(new URL("../ai-slop/order-payment.js", import.meta.url), "utf8");
  assert.match(source, /development-secret/);
});
