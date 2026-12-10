import crypto from "node:crypto";
import { HttpError } from "../utils/errors.js";

export const xenditMode = () => (process.env.XENDIT_MODE || "sandbox").toLowerCase();
export const xenditConfigured = () => xenditMode() === "sandbox"
  && /^xnd_development_/i.test(process.env.XENDIT_SECRET_KEY || "");
export const xenditWebhookConfigured = () => Boolean(process.env.XENDIT_WEBHOOK_TOKEN);
export const xenditPaymentChannels = Object.freeze(["GCASH", "PAYMAYA", "CREDIT_CARD", "BANK_TRANSFER"]);
export const isSupportedXenditPaymentChannel = (channel) => xenditPaymentChannels.includes(channel);

export async function createXenditInvoice(order, payment, paymentChannel) {
  if (!xenditConfigured()) {
    throw new HttpError(503, "Xendit sandbox integration is not configured", "PAYMENT_NOT_CONFIGURED");
  }
  if (paymentChannel && !isSupportedXenditPaymentChannel(paymentChannel)) {
    throw new HttpError(400, "Unsupported online payment method", "VALIDATION_ERROR");
  }
  const baseUrl = process.env.APP_BASE_URL || "";
  const externalId = payment.provider_reference || `FISH-${order.id}-${crypto.randomBytes(6).toString("hex")}`;
  let response;
  try {
    response = await fetch("https://api.xendit.co/v2/invoices", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.XENDIT_SECRET_KEY}:`).toString("base64")}`,
        "Content-Type": "application/json"
      },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        external_id: externalId,
        amount: Number(order.total),
        currency: "PHP",
        ...(paymentChannel ? { payment_methods: [paymentChannel] } : {}),
        success_redirect_url: baseUrl ? `${baseUrl}/?payment=success&reference=${encodeURIComponent(externalId)}` : undefined,
        failure_redirect_url: baseUrl ? `${baseUrl}/?payment=failed&reference=${encodeURIComponent(externalId)}` : undefined,
        description: `FishTrack order #${order.id}`
      })
    });
  } catch (error) {
    const providerError = new HttpError(
      502,
      "Unable to reach the online payment provider. Please try again later.",
      "PROVIDER_UNAVAILABLE"
    );
    providerError.cause = error;
    throw providerError;
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new HttpError(502, data?.message || "Xendit invoice creation failed", "PROVIDER_ERROR");
  if (!data?.id || !data?.invoice_url) throw new HttpError(502, "Xendit returned an incomplete invoice response", "PROVIDER_ERROR");
  return { externalId, providerReference: externalId, checkoutUrl: data.invoice_url };
}
