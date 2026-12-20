// Receive BudgiePay webhooks in Express. Keep the raw body for verification.
import express from "express";
import { verifyWebhook, isFinal } from "budgiepay";

const app = express();
app.post("/webhooks/budgiepay", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = verifyWebhook(req.body, req.get("Budgie-Signature"), process.env.BUDGIEPAY_WEBHOOK_SECRET);
  } catch {
    return res.sendStatus(400);
  }
  // Delivery is at least once: de-duplicate on event.id before acting.
  if (event.type.startsWith("payment.") && isFinal(event.data)) {
    console.log(`Order ${event.data.reference} is paid`);
  }
  res.json({ received: true }); // BudgiePay counts a delivery only with a JSON reply
});
app.listen(3000);
