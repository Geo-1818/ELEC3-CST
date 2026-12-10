import crypto from "node:crypto";
import { HttpError, badRequest, forbidden, notFound } from "../utils/errors.js";

const xenditMode = () => (process.env.XENDIT_MODE || "sandbox").toLowerCase();
const xenditConfigured = () => Boolean(process.env.XENDIT_SECRET_KEY);
const xenditWebhookConfigured = () => Boolean(process.env.XENDIT_WEBHOOK_TOKEN);

async function createXenditInvoice(order, payment) {
  if (!xenditConfigured()) throw new HttpError(503, "Xendit integration is not configured", "PAYMENT_NOT_CONFIGURED");
  const baseUrl = process.env.APP_BASE_URL || "";
  const externalId = payment.provider_reference || `FISH-${order.id}-${crypto.randomBytes(6).toString("hex")}`;
  const response = await fetch("https://api.xendit.co/v2/invoices", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${process.env.XENDIT_SECRET_KEY}:`).toString("base64")}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      external_id: externalId,
      amount: Number(order.total),
      currency: "PHP",
      success_redirect_url: baseUrl ? `${baseUrl}/?payment=success&reference=${encodeURIComponent(externalId)}` : undefined,
      failure_redirect_url: baseUrl ? `${baseUrl}/?payment=failed&reference=${encodeURIComponent(externalId)}` : undefined,
      description: `FishTrack order #${order.id}`
    })
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new HttpError(502, data?.message || "Xendit invoice creation failed", "PROVIDER_ERROR");
  if (!data?.id || !data?.invoice_url) throw new HttpError(502, "Xendit returned an incomplete invoice response", "PROVIDER_ERROR");
  return { externalId, providerReference: externalId, checkoutUrl: data.invoice_url };
}

export function createPaymentsController(db) {
  return {
    onlineStatus(_req, res) {
      res.json({
        provider: "Xendit",
        integrationStatus: xenditConfigured() ? "configured" : "not_configured",
        mode: xenditMode(),
        configured: xenditConfigured(),
        webhookConfigured: xenditWebhookConfigured()
      });
    },
    listOnline(req, res) {
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
      const page = Math.max(Number(req.query.page) || 1, 1);
      const offset = (page - 1) * limit;
      const total = db.prepare("SELECT COUNT(*) count FROM payments").get().count;
      const records = db.prepare("SELECT id,order_id,provider,provider_reference,amount,currency,status,checkout_url,created_at,updated_at FROM payments ORDER BY id DESC LIMIT ? OFFSET ?").all(limit, offset);
      res.json({ records, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
    },
    list(_req, res) {
      res.json(db.prepare("SELECT id,order_id,provider,provider_reference,amount,currency,status,checkout_url,created_at,updated_at FROM payments ORDER BY id").all());
    },
    async request(req, res, next) {
      const orderId = Number(req.params.orderId);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(orderId);
      if (!order) return next(notFound("Order"));
      if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
      const payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
      if (payment.status === "paid") return res.json({ reference: payment.provider_reference, amount: payment.amount, currency: payment.currency, status: "paid", checkoutUrl: null, testMode: false });
      if (payment.provider_reference && payment.checkout_url && payment.status === "pending") {
        return res.status(201).json({ reference: payment.provider_reference, amount: payment.amount, currency: payment.currency, status: "pending", checkoutUrl: payment.checkout_url, testMode: false });
      }
      try {
        const invoice = await createXenditInvoice(order, payment);
        db.prepare("UPDATE payments SET provider_reference=?,checkout_url=?,status='pending',updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
          .run(invoice.providerReference, invoice.checkoutUrl, orderId);
        res.status(201).json({ reference: invoice.externalId, providerReference: invoice.providerReference, amount: order.total, currency: "PHP", status: "pending", checkoutUrl: invoice.checkoutUrl, testMode: false });
      } catch (error) { next(error); }
    },
    webhook(req, res) {
      const configuredToken = process.env.XENDIT_WEBHOOK_TOKEN;
      const signature = req.headers["x-callback-token"] || req.headers["x-xendit-signature"] || req.headers["x-webhook-signature"];
      if (process.env.NODE_ENV === "production" && !configuredToken) return res.status(503).json({ error: "Payment webhook verification is not configured", code: "WEBHOOK_NOT_CONFIGURED" });
      if (configuredToken && signature !== configuredToken) return res.status(401).json({ error: "Invalid webhook signature", code: "UNAUTHORIZED" });
      const reference = req.body?.reference || req.body?.external_id;
      const statusMap = { paid: "paid", succeeded: "paid", success: "paid", failed: "failed", cancelled: "cancelled", expired: "expired" };
      const status = statusMap[String(req.body?.status || "").toLowerCase()];
      if (!reference || !status) return res.status(400).json({ error: "Valid payment reference and status are required", code: "VALIDATION_ERROR" });
      const payment = db.prepare("SELECT * FROM payments WHERE provider_reference=?").get(reference);
      if (!payment) return res.status(404).json({ error: "Payment not found", code: "NOT_FOUND" });
      if (req.body?.amount !== undefined && Number(req.body.amount) !== Number(payment.amount)) return res.status(400).json({ error: "Payment amount does not match the order", code: "VALIDATION_ERROR" });
      if (payment.status === "paid" && status === "paid") return res.status(200).json({ received: true, reference, status: "paid", duplicate: true });
      db.prepare("UPDATE payments SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, payment.id);
      res.status(200).json({ received: true, reference, status });
    }
  };
}
