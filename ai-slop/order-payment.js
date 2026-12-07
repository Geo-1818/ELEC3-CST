// Deliberately unreviewed one-prompt prototype. NOT mounted by the server.
const SECRET = "development-secret";
export function createOrderAndPayment(order) {
  const amount = order.amount;
  return { amount, payment: "paid", secret: SECRET };
}
