import { test } from "node:test";
import assert from "node:assert/strict";
import { BudgiePay, BudgiePayError, fromBaseUnits, isFinal, toBaseUnits, verifyWebhook, WebhookSignatureError } from "../dist/index.js";

const BODY = '{"id":"evt_1","type":"payment.paid"}';
const SIG = "t=1700000000,v1=efa51d9ca3a76699a91b6338ee3c81b938c6da8aea8f4080480d00aedf20efab";

test("amount conversion", () => {
  assert.equal(toBaseUnits("25.5", 6), "25500000");
  assert.equal(toBaseUnits("12,5", 18), "12500000000000000000");
  assert.equal(toBaseUnits("0.000001", 6), "1");
  assert.throws(() => toBaseUnits("1.0000001", 6));
  assert.throws(() => toBaseUnits("ten", 6));
  assert.equal(fromBaseUnits("25500000", 6), "25.5");
  assert.equal(fromBaseUnits("7000000", 6), "7");
  assert.equal(fromBaseUnits("1", 6), "0.000001");
});

test("webhook verification", () => {
  const ev = verifyWebhook(BODY, SIG, "whsec_test", { now: 1700000100 });
  assert.equal(ev.type, "payment.paid");
  assert.throws(() => verifyWebhook(BODY, SIG, "wrong", { now: 1700000100 }), WebhookSignatureError);
  assert.throws(() => verifyWebhook(BODY + " ", SIG, "whsec_test", { now: 1700000100 }), WebhookSignatureError);
  assert.throws(() => verifyWebhook(BODY, SIG, "whsec_test", { now: 1700001000 }), /tolerance/);
  assert.throws(() => verifyWebhook(BODY, undefined, "whsec_test"), /Missing/);
});

test("webhook verification during a secret rotation", () => {
  // A list of secrets: any one may have signed.
  assert.equal(verifyWebhook(BODY, SIG, ["whsec_new", "whsec_test"], { now: 1700000100 }).id, "evt_1");
  assert.throws(() => verifyWebhook(BODY, SIG, ["whsec_a", "whsec_b"], { now: 1700000100 }), /does not match/);
  assert.throws(() => verifyWebhook(BODY, SIG, [], { now: 1700000100 }), /No webhook secret/);
  // Several v1 signatures in one header: any one may match, wherever it is.
  const two = "t=1700000000,v1=" + "0".repeat(64) + ",v1=efa51d9ca3a76699a91b6338ee3c81b938c6da8aea8f4080480d00aedf20efab";
  assert.equal(verifyWebhook(BODY, two, "whsec_test", { now: 1700000100 }).id, "evt_1");
  assert.throws(() => verifyWebhook(BODY, "t=1700000000,v1=" + "0".repeat(64), "whsec_test", { now: 1700000100 }), /does not match/);
});

test("requests carry the key, idempotency key and parse errors", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/supported-assets")) {
      return new Response(JSON.stringify([{ id: "a1", symbol: "USDT", network: "tron", decimals: 6, status: "enabled" }]));
    }
    if (url.endsWith("/payment-intents") && init.method === "POST") {
      return new Response(JSON.stringify({ id: "p1", status: "awaiting_payment", checkout_token: "tok" }), { status: 201 });
    }
    return new Response(JSON.stringify({ error: { code: "not_found", message: "resource not found" } }), { status: 404 });
  };
  const b = new BudgiePay({ apiKey: "bk_test_x", fetch: fakeFetch });
  const p = await b.createPaymentForAmount({ amount: "25.5", symbol: "usdt", network: "tron", reference: "order-1" }, { idempotencyKey: "order-1" });
  assert.equal(b.checkoutUrl(p), "https://budgiepay.online/pay/tok");
  const post = calls.find((c) => c.init.method === "POST");
  assert.equal(post.init.headers.Authorization, "Bearer bk_test_x");
  assert.equal(post.init.headers["Idempotency-Key"], "order-1");
  assert.deepEqual(JSON.parse(post.init.body), { reference: "order-1", asset_id: "a1", amount: "25500000" });
  assert.equal(calls[0].init.headers.Authorization, undefined, "asset list is public");
  await assert.rejects(b.getPayment("nope"), (e) => e instanceof BudgiePayError && e.status === 404 && e.code === "not_found");
  assert.equal(b.isDemo, true);
  assert.equal(new BudgiePay({ apiKey: "bk_live_x" }).isDemo, false);
  await assert.rejects(b.simulatePayment("p1", "paid"), (e) => e.status === 404);
  const sim = calls.at(-1);
  assert.match(sim.url, /\/api\/v1\/payment-intents\/p1\/simulate$/);
  assert.equal(sim.init.method, "POST");
  assert.deepEqual(JSON.parse(sim.init.body), { outcome: "paid" });
  assert.equal(isFinal({ status: "confirming" }), false);
  assert.equal(isFinal({ status: "overpaid" }), true);
});
