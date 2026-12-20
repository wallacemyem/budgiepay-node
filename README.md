# BudgiePay for Node.js

Official Node.js client for [BudgiePay](https://budgiepay.online): request exact amounts of USDT and USDC, send customers to a hosted payment page, and verify signed webhooks. Written in TypeScript, no runtime dependencies, Node 18 or newer.

## Install

From the GitHub release (recommended until it is on npm):

```bash
npm install https://github.com/wallacemyem/budgiepay-node/releases/download/v0.3.1/budgiepay-0.3.1.tgz
```

Or straight from the repository (builds on install):

```bash
npm install github:wallacemyem/budgiepay-node#v0.3.1
```

## Get an API key

In the BudgiePay dashboard open **API keys & webhooks** and create a key with the scopes you need (`payments:read` and `payments:write` to take payments). Keep it in an environment variable, never in your code.

## Demo mode

Build and test without real money: create a **Demo** key (it starts with `bk_test_`) in the dashboard. Demo payments get no address and never move funds; you finish them yourself, and your webhooks fire exactly as they would for a real payment:

```js
const budgie = new BudgiePay({ apiKey: process.env.BUDGIEPAY_API_KEY }); // bk_test_...
const payment = await budgie.createPaymentForAmount({ amount: "25", symbol: "USDT", network: "tron" });
await budgie.simulatePayment(payment.id, "paid"); // or "overpaid", "expired"
```

The hosted payment page of a demo payment has the same buttons. Payments carry `livemode: false`, and each mode only sees its own payments. When you are ready, swap in a **Live** key (`bk_live_`); nothing else changes.

## Take a payment

```js
import { BudgiePay } from "budgiepay";

const budgie = new BudgiePay({ apiKey: process.env.BUDGIEPAY_API_KEY });

const payment = await budgie.createPaymentForAmount(
  { amount: "25.50", symbol: "USDT", network: "tron", reference: "order-1042", description: "Order #1042" },
  { idempotencyKey: "order-1042" },
);

// Send your customer here: it shows the exact amount, the network and a QR code.
console.log(budgie.checkoutUrl(payment));
```

`createPaymentForAmount` looks up the asset and converts `25.50` to base units for you. If you already have an `asset_id` and base units, call `createPayment` directly. Networks: `tron`, `bsc`, `polygon`, plus `ethereum`, `base`, `avalanche` when your business has turned them on.

Use your order id as the `idempotencyKey`: a retried request returns the same payment instead of a second one.

## Check a payment

```js
import { isFinal } from "budgiepay";

const p = await budgie.getPayment(payment.id);
if (isFinal(p)) {
  // paid or overpaid: safe to ship
}
```

Only `paid` and `overpaid` are final. `confirming` means a transfer arrived but is not final on-chain yet, so do not ship on it.

## Webhooks

Add an endpoint in the dashboard and copy its signing secret. Verify every delivery with the **raw** body:

```js
import express from "express";
import { verifyWebhook, isFinal } from "budgiepay";

app.post("/webhooks/budgiepay", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = verifyWebhook(req.body, req.get("Budgie-Signature"), process.env.BUDGIEPAY_WEBHOOK_SECRET);
  } catch {
    return res.sendStatus(400);
  }
  if (event.type.startsWith("payment.") && isFinal(event.data)) {
    markOrderPaid(event.data.reference);
  }
  res.json({ received: true }); // BudgiePay counts a delivery only with a JSON reply
});
```

Deliveries are at least once, so de-duplicate on `event.id`. Answer with any 2xx within 10 seconds.

## Everything else

| Method | Scope |
|---|---|
| `listAssets()`, `findAsset(symbol, network)` | none (public) |
| `createPayment(params, { idempotencyKey })`, `createPaymentForAmount(...)`, `cancelPayment(id)` | `payments:write` |
| `simulatePayment(id, outcome)` (demo keys only) | `payments:write` |
| `getPayment(id)`, `listPayments({ status, before, limit })` | `payments:read` |
| `createPaymentLink(params)` / `listPaymentLinks()`, `paymentLinkUrl(link)` | `links:write` / `links:read` |
| `listBalances()` | `balances:read` |
| `listWithdrawals()`, `getWithdrawal(id)` | `withdrawals:read` |
| `sendTestWebhook()` | `webhooks:write` |

Helpers: `toBaseUnits("25.5", 6)`, `fromBaseUnits("25500000", 6)`, `isFinal(payment)`, `verifyWebhook(body, header, secret)`.

**Rotating the webhook secret:** pass both secrets while the old one may still sign deliveries, `verifyWebhook(body, header, [newSecret, oldSecret])`, then remove the old one.

**Handling webhooks safely:**
- Treat a webhook as a sign that the payment changed: fetch it with `client.getPayment(id)` (or your own store) and act on its current state. Retries mean an older event can arrive after a newer one.
- Only move an order forward. A paid order never goes back to unpaid because a late event says so.
- Record the event `id` with a unique constraint *before* side effects, and treat a conflict as already handled.
- Answer 200 quickly and do slow work (emails, fulfilment) in a queue, so a slow handler does not time out and get the event delivered again.

Errors throw `BudgiePayError` with `status`, `code` and `message`. API keys cannot request withdrawals.

API reference: https://api.budgiepay.online/api/v1/openapi.json · Guide: https://budgiepay.online/developers

## License

MIT
