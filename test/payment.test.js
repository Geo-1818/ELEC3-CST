import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createXenditInvoice, verifyXenditToken } from "../src/services/paymentService.js";

test("Xendit mock creates invoice", async () => {
  const fetchImpl = mock.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ id: "inv-1", status: "PENDING", invoice_url: "https://test.local/pay" })
  }));
  process.env.XENDIT_SECRET_KEY = "test-xendit-key";
  const result = await createXenditInvoice({ amount: 430, reference: "FSH-PAY-1", fetchImpl });
  assert.equal(result.id, "inv-1");
  assert.equal(result.status, "PENDING");
});

test("Xendit mock rejects HTTP failure", async () => {
  process.env.XENDIT_SECRET_KEY = "test-xendit-key";
  await assert.rejects(() => createXenditInvoice({
    amount: 430,
    reference: "FSH-PAY-2",
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) })
  }), /HTTP 401/);
});

test("Xendit mock rejects timeout", async () => {
  process.env.XENDIT_SECRET_KEY = "test-xendit-key";
  await assert.rejects(() => createXenditInvoice({
    amount: 430,
    reference: "FSH-PAY-3",
    fetchImpl: async () => { throw new DOMException("Timeout", "TimeoutError"); }
  }), /Timeout/);
});

test("timing-safe webhook token accepts exact token", () => {
  assert.equal(verifyXenditToken("secret-token", "secret-token"), true);
});

test("timing-safe webhook token rejects wrong token", () => {
  assert.equal(verifyXenditToken("wrong-token", "secret-token"), false);
});

test("timing-safe webhook token rejects missing token", () => {
  assert.equal(verifyXenditToken(undefined, undefined), false);
});
