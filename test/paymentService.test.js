import { test } from "node:test";
import assert from "node:assert/strict";
import { createXenditInvoice } from "../src/services/paymentService.js";

test("Xendit invoice request uses mocked fetch and maps checkout response", async (t) => {
  const previousKey = process.env.XENDIT_SECRET_KEY;
  const previousMode = process.env.XENDIT_MODE;
  process.env.XENDIT_SECRET_KEY = "xnd_development_mock_key";
  process.env.XENDIT_MODE = "sandbox";
  t.after(() => {
    if (previousKey === undefined) delete process.env.XENDIT_SECRET_KEY;
    else process.env.XENDIT_SECRET_KEY = previousKey;
    if (previousMode === undefined) delete process.env.XENDIT_MODE;
    else process.env.XENDIT_MODE = previousMode;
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
  const previousMode = process.env.XENDIT_MODE;
  process.env.XENDIT_SECRET_KEY = "xnd_development_mock_key";
  process.env.XENDIT_MODE = "sandbox";
  t.after(() => {
    if (previousKey === undefined) delete process.env.XENDIT_SECRET_KEY;
    else process.env.XENDIT_SECRET_KEY = previousKey;
    if (previousMode === undefined) delete process.env.XENDIT_MODE;
    else process.env.XENDIT_MODE = previousMode;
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

test("Xendit invoice creation rejects production keys and non-sandbox mode", async (t) => {
  const previousKey = process.env.XENDIT_SECRET_KEY;
  const previousMode = process.env.XENDIT_MODE;
  t.after(() => {
    if (previousKey === undefined) delete process.env.XENDIT_SECRET_KEY;
    else process.env.XENDIT_SECRET_KEY = previousKey;
    if (previousMode === undefined) delete process.env.XENDIT_MODE;
    else process.env.XENDIT_MODE = previousMode;
  });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("fetch must not be called for production credentials");
  });

  for (const [mode, key] of [
    ["sandbox", "xnd_production_not-allowed"],
    ["production", "xnd_development_mock_key"]
  ]) {
    process.env.XENDIT_MODE = mode;
    process.env.XENDIT_SECRET_KEY = key;
    await assert.rejects(
      createXenditInvoice({ id: 42, total: 500 }, { provider_reference: "FISH-42-TEST" }),
      (error) => error.status === 503 && error.code === "PAYMENT_NOT_CONFIGURED"
    );
  }

  assert.equal(fetchMock.mock.callCount(), 0);
});
