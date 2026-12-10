import { test } from "node:test";
import assert from "node:assert/strict";
import { createXenditInvoice } from "../src/services/paymentService.js";

test("Xendit invoice request uses mocked fetch and maps checkout response", async (t) => {
  const previousKey = process.env.XENDIT_SECRET_KEY;
  process.env.XENDIT_SECRET_KEY = "xnd_test_mock_key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.XENDIT_SECRET_KEY;
    else process.env.XENDIT_SECRET_KEY = previousKey;
  });
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.xendit.co/v2/invoices");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body).payment_methods, ["GCASH"]);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "invoice-mock-id", invoice_url: "https://checkout.test/invoice-mock-id" })
    };
  });

  const invoice = await createXenditInvoice({ id: 42, total: 500 }, { provider_reference: "FISH-42-TEST" }, "GCASH");

  assert.deepEqual(invoice, {
    externalId: "FISH-42-TEST",
    providerReference: "FISH-42-TEST",
    checkoutUrl: "https://checkout.test/invoice-mock-id"
  });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("Xendit connectivity failures return an actionable provider error", async (t) => {
  const previousKey = process.env.XENDIT_SECRET_KEY;
  process.env.XENDIT_SECRET_KEY = "xnd_test_mock_key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.XENDIT_SECRET_KEY;
    else process.env.XENDIT_SECRET_KEY = previousKey;
  });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("network unavailable");
  });

  await assert.rejects(
    createXenditInvoice({ id: 42, total: 500 }, { provider_reference: "FISH-42-TEST" }, "GCASH"),
    (error) => error.status === 502
      && error.code === "PROVIDER_UNAVAILABLE"
      && error.message === "Unable to reach the online payment provider. Please try again later."
  );
});
