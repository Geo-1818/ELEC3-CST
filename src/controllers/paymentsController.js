import { notFound, forbidden, badRequest } from "../utils/errors.js";
import { orderEvents } from "../events/orderEvents.js";
import {
  createXenditInvoice,
  isSupportedXenditPaymentChannel,
  xenditMode,
  xenditConfigured,
  xenditWebhookConfigured
} from "../services/paymentService.js";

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
      if (!payment) return next(notFound("Payment"));
      if (payment.provider === "cash_on_delivery") return next(badRequest("Cash-on-delivery orders do not use online checkout"));
      const paymentChannel = req.body.paymentChannel ?? payment.payment_channel;
      if (paymentChannel && !isSupportedXenditPaymentChannel(paymentChannel)) {
        return next(badRequest("Choose a supported online payment method"));
      }
      if (payment.payment_channel && paymentChannel && payment.payment_channel !== paymentChannel) {
        return next(badRequest("This order already has a different online payment method selected"));
      }
      if (payment.status === "paid") return res.json({ reference: payment.provider_reference, amount: payment.amount, currency: payment.currency, status: "paid", checkoutUrl: null, testMode: xenditMode() === "sandbox" && xenditConfigured() });
      if (xenditConfigured() && payment.provider_reference && payment.checkout_url && payment.status === "pending") {
        return res.status(201).json({ reference: payment.provider_reference, amount: payment.amount, currency: payment.currency, status: "pending", checkoutUrl: payment.checkout_url, testMode: true });
      }
      try {
        if (paymentChannel && !payment.payment_channel) {
          db.prepare("UPDATE payments SET payment_channel=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
            .run(paymentChannel, orderId);
        }
        const invoice = await createXenditInvoice(order, payment, paymentChannel);
        db.prepare("UPDATE payments SET provider_reference=?,checkout_url=?,status='pending',updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
          .run(invoice.providerReference, invoice.checkoutUrl, orderId);
        res.status(201).json({ reference: invoice.externalId, providerReference: invoice.providerReference, amount: order.total, currency: "PHP", status: "pending", checkoutUrl: invoice.checkoutUrl, testMode: true });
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
      const order = db.prepare("SELECT customer_id FROM orders WHERE id=?").get(payment.order_id);
      orderEvents.emit("payment:statusChanged", { db, orderId: payment.order_id, customerId: order?.customer_id, status });
      res.status(200).json({ received: true, reference, status });
    }
  };
}
