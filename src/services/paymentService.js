import crypto from "node:crypto";

export function verifyXenditToken(headerToken, expectedToken) {
  if (!expectedToken || typeof headerToken !== "string") return false;
  const actual = Buffer.from(headerToken);
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export async function createXenditInvoice({ amount, reference, description, fetchImpl = fetch }) {
  const secret = process.env.XENDIT_SECRET_KEY;
  if (!secret) throw new Error("XENDIT_SECRET_KEY is not configured");
  const response = await fetchImpl("https://api.xendit.co/v2/invoices", {
    method: "POST",
    headers: {
      "Authorization": `Basic ${Buffer.from(`${secret}:`).toString("base64")}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      external_id: reference,
      amount: Number(amount),
      description: description || `FishTrack order ${reference}`,
      currency: "PHP"
    }),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Xendit returned HTTP ${response.status}`);
  const invoice = await response.json();
  if (!invoice?.id) throw new Error("Xendit did not return an invoice id");
  return { id: invoice.id, reference, status: String(invoice.status || "PENDING").toUpperCase(), checkoutUrl: invoice.invoice_url || null };
}
