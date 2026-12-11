import { notFound, forbidden, badRequest } from "../utils/errors.js";
import { runTransaction } from "../db/database.js";
import { orderEvents, recordPaymentHistory } from "../events/orderEvents.js";
import {
  createXenditInvoice,
  isSupportedXenditPaymentChannel,
  xenditMode,
  xenditConfigured,
  xenditWebhookConfigured
} from "../services/paymentService.js";

function updatePaymentStatus(db, payment, status, { user, source, remarks = null, verifiedAt = null, refundReference = null } = {}) {
  const updated = db.prepare(`
    UPDATE payments
    SET status=?,verified_by=COALESCE(?,verified_by),verified_at=COALESCE(?,verified_at),
      refund_reference=COALESCE(?,refund_reference),refunded_at=CASE WHEN ?='refunded' THEN ? ELSE refunded_at END,
      updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND status=?
  `).run(status, user?.id ?? null, verifiedAt, refundReference, status, verifiedAt, payment.id, payment.status);
  if (updated.changes !== 1) throw badRequest("Payment status has already changed");
  const historyId = recordPaymentHistory(db, {
    paymentId: payment.id,
    previousStatus: payment.status,
    newStatus: status,
    user,
    source,
    remarks
  });
  return historyId;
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
      const total = db.prepare("SELECT COUNT(*) count FROM payments WHERE provider<>'cash_on_delivery'").get().count;
      const records = db.prepare("SELECT id,order_id,provider,provider_reference,amount,currency,status,checkout_url,verified_by,verified_at,refund_reference,refunded_at,created_at,updated_at FROM payments WHERE provider<>'cash_on_delivery' ORDER BY id DESC LIMIT ? OFFSET ?").all(limit, offset);
      res.json({ records, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
    },
    list(_req, res) {
      res.json(db.prepare(`
        SELECT p.id,p.order_id,o.customer_id,customer.name customer_name,p.provider payment_method,
          p.payment_channel,p.status payment_status,p.amount,p.currency,p.provider_reference,
          p.created_at,p.verified_at,COALESCE(p.verified_at,p.updated_at,p.created_at) payment_date,
          p.updated_at,p.refund_reference,p.refunded_at
        FROM payments p
        JOIN orders o ON o.id=p.order_id
        JOIN users customer ON customer.id=o.customer_id
        ORDER BY p.id DESC
      `).all());
    },
    pendingVerifications(_req, res) {
      res.json(db.prepare(`
        SELECT v.id verification_id,v.order_id,v.submitted_at,v.status verification_status,
          p.amount,p.currency,p.status payment_status,u.name customer_name,o.total
        FROM payment_verification_requests v
        JOIN payments p ON p.order_id=v.order_id
        JOIN orders o ON o.id=v.order_id
        JOIN users u ON u.id=o.customer_id
        WHERE v.status='pending' ORDER BY v.submitted_at
      `).all());
    },
    submitProof(req, res, next) {
      const orderId = Number(req.params.orderId);
      const order = db.prepare("SELECT customer_id FROM orders WHERE id=?").get(orderId);
      if (!order) return next(notFound("Order"));
      if (req.user.role !== "customer" || order.customer_id !== req.user.id) return next(forbidden());
      const payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
      if (!payment) return next(notFound("Payment"));
      if (payment.provider === "cash_on_delivery") return next(badRequest("Cash-on-delivery payments do not use payment proof verification"));
      if (["paid", "refunded"].includes(payment.status)) return next(badRequest("This payment cannot be submitted for verification"));
      const proof = typeof req.body.proof === "string" ? req.body.proof.trim() : "";
      if (!proof) return next(badRequest("Payment proof is required"));
      if (proof.length > 900000) return next(badRequest("Payment proof is too large"));
      if (proof.startsWith("data:") && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(proof)) {
        return next(badRequest("Payment proof image must be a JPEG, PNG, or WebP data URL"));
      }
      if (db.prepare("SELECT id FROM payment_verification_requests WHERE order_id=? AND status='pending'").get(orderId)) {
        return next(badRequest("A payment verification request is already pending"));
      }
      let requestId;
      let historyId;
      try {
        runTransaction(db, () => {
          const result = db.prepare(`
            INSERT INTO payment_verification_requests (order_id,submitted_by,proof,status)
            VALUES (?,?,?,'pending')
          `).run(orderId, req.user.id, proof);
          requestId = Number(result.lastInsertRowid);
          if (["failed", "expired"].includes(payment.status)) {
            const reopened = db.prepare(`
              UPDATE payments SET status='pending',verified_by=NULL,verified_at=NULL,updated_at=CURRENT_TIMESTAMP
              WHERE id=? AND status=?
            `).run(payment.id, payment.status);
            if (reopened.changes !== 1) throw badRequest("Payment status has already changed");
            historyId = recordPaymentHistory(db, {
              paymentId: payment.id,
              previousStatus: payment.status,
              newStatus: "pending",
              user: req.user,
              source: "proof_resubmission",
              remarks: "Customer submitted new payment proof"
            });
          }
        });
      } catch (error) { return next(error); }
      orderEvents.emit("payment:verificationRequested", { db, requestId, orderId });
      if (["failed", "expired"].includes(payment.status)) {
        orderEvents.emit("payment:statusChanged", {
          db, paymentId: payment.id, orderId, customerId: order.customer_id, status: "pending", historyId
        });
      }
      res.status(201).json(db.prepare("SELECT id,order_id,status,submitted_at FROM payment_verification_requests WHERE id=?").get(requestId));
    },
    verify(req, res, next) {
      const orderId = Number(req.params.orderId);
      const decision = req.body.decision;
      if (!["approved", "rejected"].includes(decision)) return next(badRequest("decision must be approved or rejected"));
      const request = db.prepare("SELECT * FROM payment_verification_requests WHERE order_id=? AND status='pending' ORDER BY id DESC LIMIT 1").get(orderId);
      if (!request) return next(notFound("Pending payment verification request"));
      const payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
      if (!payment) return next(notFound("Payment"));
      if (payment.provider === "cash_on_delivery") return next(badRequest("Cash-on-delivery payments cannot be verified through customer-submitted proof"));
      if (!["pending", "failed"].includes(payment.status)) return next(badRequest("Only pending or failed payments can be verified"));
      const nextStatus = decision === "approved" ? "paid" : "failed";
      const verifiedAt = new Date().toISOString();
      const remarks = typeof req.body.remarks === "string" ? req.body.remarks.trim().slice(0, 1000) : null;
      let historyId;
      try {
        runTransaction(db, () => {
          const requestUpdate = db.prepare(`
            UPDATE payment_verification_requests
            SET status=?,decided_by=?,decided_at=?,decision_remarks=?
            WHERE id=? AND status='pending'
          `).run(decision, req.user.id, verifiedAt, remarks, request.id);
          if (requestUpdate.changes !== 1) throw badRequest("Payment verification request has already been processed");
          historyId = updatePaymentStatus(db, payment, nextStatus, {
            user: req.user,
            source: "admin_verification",
            remarks: remarks || `Payment proof ${decision}`,
            verifiedAt
          });
        });
      } catch (error) { return next(error); }
      orderEvents.emit("payment:statusChanged", {
        db, paymentId: payment.id, orderId, customerId: request.submitted_by, status: nextStatus, historyId
      });
      res.json({ orderId, status: nextStatus, verifiedBy: req.user.id, verifiedAt });
    },
    refund(req, res, next) {
      const orderId = Number(req.params.orderId);
      const payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
      if (!payment) return next(notFound("Payment"));
      if (payment.status !== "paid") return next(badRequest("Only a paid payment can be recorded as refunded"));
      const refundReference = typeof req.body.refundReference === "string" ? req.body.refundReference.trim() : "";
      if (!refundReference || refundReference.length > 200) {
        return next(badRequest("A successful refund reference of 1 to 200 characters is required"));
      }
      const refundedAt = new Date().toISOString();
      let historyId;
      try {
        runTransaction(db, () => {
          historyId = updatePaymentStatus(db, payment, "refunded", {
            user: req.user,
            source: "refund_record",
            remarks: `Externally processed refund: ${refundReference}`,
            verifiedAt: refundedAt,
            refundReference
          });
        });
      } catch (error) { return next(error); }
      const order = db.prepare("SELECT customer_id FROM orders WHERE id=?").get(orderId);
      orderEvents.emit("payment:statusChanged", {
        db, paymentId: payment.id, orderId, customerId: order.customer_id, status: "refunded", historyId
      });
      res.json({ orderId, status: "refunded", refundReference, refundedAt });
    },
    recordCashCollection(req, res, next) {
      const orderId = Number(req.params.orderId);
      const order = db.prepare("SELECT customer_id,status FROM orders WHERE id=?").get(orderId);
      if (!order) return next(notFound("Order"));
      const delivery = db.prepare("SELECT personnel_id FROM deliveries WHERE order_id=?").get(orderId);
      if (!delivery) return next(notFound("Delivery"));
      if (req.user.role !== "delivery" || delivery.personnel_id !== req.user.id) return next(forbidden());
      if (order.status !== "awaiting_receipt_confirmation") {
        return next(badRequest("Cash can only be recorded after the delivery handoff"));
      }
      const payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
      if (!payment) return next(notFound("Payment"));
      if (payment.provider !== "cash_on_delivery") return next(badRequest("This order does not use cash on delivery"));
      if (payment.status !== "pending") return next(badRequest("Cash collection has already been recorded"));
      const verifiedAt = new Date().toISOString();
      let historyId;
      try {
        runTransaction(db, () => {
          historyId = updatePaymentStatus(db, payment, "paid", {
            user: req.user,
            source: "cash_on_delivery_collection",
            remarks: "Delivery personnel recorded cash collection",
            verifiedAt
          });
        });
      } catch (error) { return next(error); }
      orderEvents.emit("payment:statusChanged", {
        db, paymentId: payment.id, orderId, customerId: order.customer_id, status: "paid", historyId
      });
      res.json({ orderId, status: "paid", verifiedBy: req.user.id, verifiedAt });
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
      const statusMap = { paid: "paid", succeeded: "paid", success: "paid", failed: "failed", cancelled: "failed", expired: "expired" };
      const status = statusMap[String(req.body?.status || "").toLowerCase()];
      if (!reference || !status) return res.status(400).json({ error: "Valid payment reference and status are required", code: "VALIDATION_ERROR" });
      const payment = db.prepare("SELECT * FROM payments WHERE provider_reference=?").get(reference);
      if (!payment) return res.status(404).json({ error: "Payment not found", code: "NOT_FOUND" });
      if (req.body?.amount !== undefined && Number(req.body.amount) !== Number(payment.amount)) return res.status(400).json({ error: "Payment amount does not match the order", code: "VALIDATION_ERROR" });
      if (payment.status === "paid" && status === "paid") return res.status(200).json({ received: true, reference, status: "paid", duplicate: true });
      const order = db.prepare("SELECT customer_id FROM orders WHERE id=?").get(payment.order_id);
      let historyId;
      try {
        runTransaction(db, () => {
          historyId = updatePaymentStatus(db, payment, status, {
            source: "provider_webhook",
            remarks: `Provider reported ${status}`
          });
          if (status === "paid") {
            db.prepare(`
              UPDATE payment_verification_requests
              SET status='approved',decided_at=CURRENT_TIMESTAMP,decision_remarks='Verified by payment provider'
              WHERE order_id=? AND status='pending'
            `).run(payment.order_id);
          }
        });
      } catch (error) {
        return res.status(error.status || 500).json({ error: error.message, code: error.code || "HTTP_ERROR" });
      }
      orderEvents.emit("payment:statusChanged", {
        db, paymentId: payment.id, orderId: payment.order_id, customerId: order.customer_id, status, historyId
      });
      res.status(200).json({ received: true, reference, status });
    }
  };
}
