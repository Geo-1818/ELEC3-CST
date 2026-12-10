import assert from "node:assert/strict";
import {
  calculateOrderTotals as engineeredTotals,
  transitionOrder as engineeredTransition,
  validateOrderItems as engineeredValidation
} from "../src/services/orderService.js";

const checks = [
  {
    name: "accept quantity 1",
    run({ validateOrderItems }) {
      assert.deepEqual(validateOrderItems([{ productId: 1, quantity: 1 }]), [{ productId: 1, quantity: 1 }]);
    }
  },
  {
    name: "reject duplicate products",
    run({ validateOrderItems }) {
      assert.throws(() => validateOrderItems([
        { productId: 1, quantity: 1 },
        { productId: 1, quantity: 2 }
      ]));
    }
  },
  {
    name: "clamp negative delivery fee",
    run({ calculateOrderTotals }) {
      assert.deepEqual(calculateOrderTotals([{ quantity: 1, unitPrice: 100 }], -25), {
        subtotal: 100,
        deliveryFee: 0,
        total: 100
      });
    }
  },
  {
    name: "allow pending to confirmed",
    run({ transitionOrder }) {
      assert.equal(transitionOrder("pending", "confirmed"), "confirmed");
    }
  },
  {
    name: "reject invalid transition",
    run({ transitionOrder }) {
      assert.throws(() => transitionOrder("delivered", "cancelled"));
    }
  }
];

const engineered = {
  validateOrderItems: engineeredValidation,
  calculateOrderTotals: engineeredTotals,
  transitionOrder: engineeredTransition
};
let slop;
let slopLoadError;
try {
  slop = await import("./implementation.mjs");
} catch (error) {
  slopLoadError = error;
}

const results = [];
for (const [version, implementation] of [["AI slop", slop], ["Engineered", engineered]]) {
  for (const check of checks) {
    if (!implementation) {
      results.push({ Version: version, Check: check.name, Result: "FAIL", Detail: "TODO(team): add authentic ai-slop/implementation.mjs" });
      continue;
    }
    try {
      check.run(implementation);
      results.push({ Version: version, Check: check.name, Result: "PASS", Detail: "" });
    } catch (error) {
      results.push({ Version: version, Check: check.name, Result: "FAIL", Detail: error.message });
    }
  }
}

console.table(results);
if (slopLoadError) console.error(`AI slop module could not be loaded: ${slopLoadError.message}`);
const failures = results.filter((result) => result.Result === "FAIL").length;
console.log(`${results.length - failures}/${results.length} checks passed`);
if (failures > 0) process.exitCode = 1;
