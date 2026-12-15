"use strict";

const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const {
  commissionCents,
  configuration,
  createServer,
  priceToCents,
  validateListing
} = require("../server");

const servers = [];

async function listen(server) {
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

after(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

function configured() {
  return configuration({
    PAYPAL_MODE: "sandbox",
    PAYPAL_CLIENT_ID: "sandbox-client",
    PAYPAL_CLIENT_SECRET: "sandbox-secret",
    PAYPAL_PARTNER_ID: "partner-merchant",
    PAYPAL_PLATFORM_MERCHANT_ID: "platform-merchant",
    PAYPAL_CURRENCY: "GBP"
  });
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return payload; }
  };
}

test("money helpers use integer minor units and an 8% commission", () => {
  assert.equal(priceToCents(19.99), 1999);
  assert.equal(priceToCents(0), null);
  assert.equal(priceToCents(Number.NaN), null);
  assert.equal(commissionCents(1999), 160);
  assert.equal(commissionCents(10000), 800);
  assert.throws(() => commissionCents(0), /positive number of cents/);
});

test("listing validation rejects malformed prices and accepts free posts", () => {
  const base = {
    title: "Copper pipe",
    category: "copper",
    description: "",
    location: "Bristol",
    seller: "Jamie",
    priceType: "Free",
    price: 0
  };
  assert.equal(validateListing(base).priceCents, 0);
  assert.throws(() => validateListing({ ...base, priceType: "For sale", price: -2 }), /sale price greater than zero/);
  assert.throws(() => validateListing({ ...base, category: "unknown" }), /valid material category/);
});

test("checkout creates a server-priced PayPal order with the platform fee and captures it once", async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/v1/oauth2/token")) return jsonResponse(200, { access_token: "mock-access-token" });
    if (url.endsWith("/v2/checkout/orders")) return jsonResponse(201, { id: "ORDER-123", status: "CREATED" });
    if (url.endsWith("/v2/checkout/orders/ORDER-123/capture")) {
      return jsonResponse(201, { id: "ORDER-123", status: "COMPLETED" });
    }
    throw new Error(`Unexpected PayPal request: ${url}`);
  };
  const listing = {
    id: "community-1",
    title: "Copper pipe",
    category: "copper",
    description: "Clean offcuts",
    location: "Bristol",
    seller: "Jamie",
    priceType: "For sale",
    price: 19.99,
    sellerMerchantId: "seller-merchant",
    sold: false
  };
  const store = { listings: [listing], orders: [], sellers: [], onboardingStates: [] };
  const server = createServer({ config: configured(), fetch: fakeFetch, store });
  const origin = await listen(server);

  const orderResponse = await fetch(`${origin}/api/paypal/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ listingId: "community-1" })
  });
  assert.equal(orderResponse.status, 201);
  assert.deepEqual(await orderResponse.json(), { id: "ORDER-123" });

  const createRequest = calls.find((call) => call.url.endsWith("/v2/checkout/orders"));
  const createBody = JSON.parse(createRequest.options.body);
  assert.equal(createBody.purchase_units[0].amount.value, "19.99");
  assert.equal(createBody.purchase_units[0].payee.merchant_id, "seller-merchant");
  assert.equal(createBody.purchase_units[0].payment_instruction.platform_fees[0].amount.value, "1.60");
  assert.equal(createBody.purchase_units[0].payment_instruction.platform_fees[0].payee.merchant_id, "platform-merchant");

  const captureResponse = await fetch(`${origin}/api/paypal/orders/ORDER-123/capture`, {
    method: "POST",
    headers: { Origin: origin }
  });
  assert.equal(captureResponse.status, 200);
  assert.deepEqual(await captureResponse.json(), { status: "COMPLETED", listingId: "community-1" });
  assert.equal(listing.sold, true);
  assert.equal(store.orders[0].status, "COMPLETED");

  const secondOrderResponse = await fetch(`${origin}/api/paypal/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ listingId: "community-1" })
  });
  assert.equal(secondOrderResponse.status, 409);
});

test("checkout stays disabled until complete PayPal partner configuration is present", async () => {
  const config = configuration({
    PAYPAL_CLIENT_ID: "client",
    PAYPAL_CLIENT_SECRET: "secret",
    PAYPAL_PLATFORM_MERCHANT_ID: "platform"
  });
  assert.equal(config.ready, false);
  const server = createServer({ config, store: { listings: [], orders: [], sellers: [], onboardingStates: [] } });
  const origin = await listen(server);
  const response = await fetch(`${origin}/api/paypal/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ listingId: "anything" })
  });
  assert.equal(response.status, 503);
});
