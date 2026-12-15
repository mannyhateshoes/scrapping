"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, ".data");
const DATA_FILE = path.join(DATA_DIR, "store.json");
const COMMISSION_BPS = 800;
const MAX_BODY_BYTES = 16 * 1024;
const RESERVATION_MS = 15 * 60 * 1000;
const SESSION_COOKIE = "scrapscout_session";

function loadEnvironmentFile(file = path.join(ROOT, ".env")) {
  let contents;
  try {
    contents = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith("#") || process.env[match[1]] !== undefined) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
}

const sampleListings = [
  { id: "sample-1", title: "Brass taps, set of 4", category: "brass", description: "Removed during a bathroom refit. All in good condition.", location: "Bristol, BS5", seller: "Jamie", priceType: "Free", price: 0, icon: "🚰", tone: "brass-tone", distance: 1.2, createdAt: 4, sample: true },
  { id: "sample-2", title: "Copper pipe offcuts", category: "copper", description: "Mixed lengths, around 8kg. Collection only.", location: "Bristol, BS3", seller: "Rae", priceType: "For sale", price: 12, icon: "〰️", tone: "copper-tone", distance: 2.8, createdAt: 3, sample: true },
  { id: "sample-3", title: "Old steel garden gate", category: "steel", description: "Solid gate, some rust. Could be repaired or reused.", location: "Bath, BA2", seller: "Morgan", priceType: "Free", price: 0, icon: "▤", tone: "steel-tone", distance: 11.4, createdAt: 2, sample: true },
  { id: "sample-4", title: "Mixed metal workshop bits", category: "metal", description: "Old hinges, brackets and offcuts. Take the lot.", location: "Keynsham, BS31", seller: "Alex", priceType: "Free", price: 0, icon: "⚙", tone: "", distance: 6.7, createdAt: 1, sample: true },
  { id: "sample-5", title: "Cast iron radiator", category: "steel", description: "Heavy, needs two people to move. Ground floor.", location: "Bristol, BS6", seller: "Sam", priceType: "For sale", price: 20, icon: "▥", tone: "steel-tone", distance: 3.1, createdAt: 0, sample: true },
  { id: "sample-6", title: "Old hand tools & fixings", category: "other", description: "A box of assorted tools and screws from a shed clear-out.", location: "Bath, BA1", seller: "Taylor", priceType: "Free", price: 0, icon: "🔧", tone: "other-tone", distance: 13.2, createdAt: 5, sample: true },
  { id: "sample-7", title: "Brass door handles", category: "brass", description: "Six matching handles, removed from an old house.", location: "Bristol, BS2", seller: "Casey", priceType: "For sale", price: 8, icon: "◉", tone: "brass-tone", distance: 2.1, createdAt: 6, sample: true },
  { id: "sample-8", title: "Aluminium ladder", category: "metal", description: "A little battered but still sturdy. 6ft ladder.", location: "Saltford, BS31", seller: "Jordan", priceType: "Free", price: 0, icon: "╫", tone: "other-tone", distance: 8.3, createdAt: 7, sample: true }
];

function configuration(env = process.env) {
  const mode = env.PAYPAL_MODE === "live" ? "live" : "sandbox";
  const credentialsPresent = Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
  const partnerPresent = Boolean(env.PAYPAL_PARTNER_ID && env.PAYPAL_PLATFORM_MERCHANT_ID);
  return {
    mode,
    clientId: env.PAYPAL_CLIENT_ID || "",
    clientSecret: env.PAYPAL_CLIENT_SECRET || "",
    partnerId: env.PAYPAL_PARTNER_ID || "",
    platformMerchantId: env.PAYPAL_PLATFORM_MERCHANT_ID || "",
    partnerAttributionId: env.PAYPAL_PARTNER_ATTRIBUTION_ID || "",
    webhookId: env.PAYPAL_WEBHOOK_ID || "",
    currency: (env.PAYPAL_CURRENCY || "GBP").toUpperCase(),
    appBaseUrl: env.APP_BASE_URL || "",
    ready: credentialsPresent && partnerPresent,
    apiBase: mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com"
  };
}

function emptyStore() {
  return { listings: [], orders: [], sellers: [], onboardingStates: [] };
}

function loadStore() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return {
      listings: Array.isArray(data.listings) ? data.listings : [],
      orders: Array.isArray(data.orders) ? data.orders : [],
      sellers: Array.isArray(data.sellers) ? data.sellers : [],
      onboardingStates: Array.isArray(data.onboardingStates) ? data.onboardingStates : []
    };
  } catch (error) {
    if (error.code === "ENOENT") return emptyStore();
    throw new Error(`Could not load marketplace data: ${error.message}`);
  }
}

function saveStore(store, file = DATA_FILE) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function priceToCents(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const cents = Math.round(value * 100);
  return cents > 0 && cents <= 100_000_000 ? cents : null;
}

function commissionCents(amountCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new TypeError("Sale amount must be a positive number of cents.");
  }
  return Math.round((amountCents * COMMISSION_BPS) / 10_000);
}

function formatMoney(cents) {
  return (cents / 100).toFixed(2);
}

function safeEqual(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));
  return first.length === second.length && crypto.timingSafeEqual(first, second);
}

function cookieValue(request, name) {
  const cookie = request.headers.cookie || "";
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator >= 0 && part.slice(0, separator).trim() === name) {
      return decodeURIComponent(part.slice(separator + 1).trim());
    }
  }
  return "";
}

function hashSession(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function respond(response, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...headers
  });
  response.end(payload);
}

function redirect(response, location, headers = {}) {
  response.writeHead(303, { Location: location, "Cache-Control": "no-store", ...headers });
  response.end();
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body is too large."), { status: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function baseUrl(request, config) {
  if (config.appBaseUrl) return config.appBaseUrl.replace(/\/+$/, "");
  const protocol = request.socket.encrypted ? "https" : "http";
  return `${protocol}://${request.headers.host}`;
}

function makeCookie(token, request, config, maxAge = 60 * 60 * 24 * 30) {
  const secure = config.appBaseUrl.startsWith("https://") || request.socket.encrypted;
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function getSeller(request, store) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = hashSession(token);
  return store.sellers.find((seller) => seller.sessionHash === tokenHash) || null;
}

function paypalAssertion(clientId, merchantId) {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iss: clientId, payer_id: merchantId })).toString("base64url");
  return `${header}.${payload}.`;
}

async function paypalAccessToken(config, fetchImpl) {
  if (!config.ready) throw new Error("PayPal sandbox credentials and platform merchant ID are not configured.");
  const response = await fetchImpl(`${config.apiBase}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) {
    throw new Error(`PayPal authentication failed (${response.status}): ${data.error_description || data.message || "unknown provider error"}`);
  }
  return data.access_token;
}

async function paypalRequest(config, fetchImpl, url, options = {}) {
  const token = await paypalAccessToken(config, fetchImpl);
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...options.headers
  };
  if (config.partnerAttributionId) headers["PayPal-Partner-Attribution-Id"] = config.partnerAttributionId;
  const response = await fetchImpl(`${config.apiBase}${url}`, { ...options, headers });
  const data = await response.json();
  if (!response.ok) {
    const message = data.message || data.error_description || "unknown provider error";
    throw new Error(`PayPal request failed (${response.status}): ${message}`);
  }
  return data;
}

function validateListing(body) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const category = typeof body.category === "string" ? body.category : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const location = typeof body.location === "string" ? body.location.trim() : "";
  const seller = typeof body.seller === "string" ? body.seller.trim() : "";
  const allowedCategories = new Set(["metal", "brass", "copper", "steel", "other"]);
  const priceType = body.priceType;
  const priceCents = priceType === "For sale" ? priceToCents(body.price) : priceType === "Free" ? 0 : null;

  if (!title || title.length > 70) throw Object.assign(new Error("Enter a title of 1–70 characters."), { status: 400 });
  if (!allowedCategories.has(category)) throw Object.assign(new Error("Choose a valid material category."), { status: 400 });
  if (description.length > 220) throw Object.assign(new Error("Details must be 220 characters or fewer."), { status: 400 });
  if (!location || location.length > 50) throw Object.assign(new Error("Enter a town or postcode of 1–50 characters."), { status: 400 });
  if (!seller || seller.length > 40) throw Object.assign(new Error("Enter a seller name of 1–40 characters."), { status: 400 });
  if (priceCents === null) throw Object.assign(new Error("Enter a sale price greater than zero, up to £1,000,000."), { status: 400 });
  return { title, category, description, location, seller, priceType, priceCents };
}

function publicListing(listing) {
  const { sellerMerchantId, reservedOrderId, reservedUntil, ...publicFields } = listing;
  return {
    ...publicFields,
    paymentEnabled: Boolean(sellerMerchantId) && !listing.sold && listing.priceType === "For sale"
  };
}

function createServer(options = {}) {
  const config = options.config || configuration(options.env || process.env);
  const fetchImpl = options.fetch || globalThis.fetch;
  const store = options.store || loadStore();
  const persist = () => {
    if (!options.store) saveStore(store);
  };

  async function handle(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const pathname = url.pathname;
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    response.setHeader("X-Frame-Options", "DENY");

    if (request.method === "GET" && pathname === "/api/listings") {
      return respond(response, 200, [...store.listings.map(publicListing), ...sampleListings]);
    }
    if (request.method === "GET" && pathname === "/api/paypal/config") {
      return respond(response, 200, {
        ready: config.ready,
        clientId: config.ready ? config.clientId : "",
        currency: config.currency,
        commissionPercent: COMMISSION_BPS / 100,
        mode: config.mode
      });
    }
    if (request.method === "GET" && pathname === "/api/paypal/seller-status") {
      const seller = getSeller(request, store);
      return respond(response, 200, { connected: Boolean(seller), merchantId: seller ? seller.merchantId : null });
    }
    if (request.method === "GET" && pathname === "/api/health") {
      return respond(response, 200, { status: "ok" });
    }

    if (!pathname.startsWith("/api/")) return serveStatic(pathname, response);
    if (request.method !== "POST") return respond(response, 405, { error: "Method not allowed." }, { Allow: "POST" });

    const origin = request.headers.origin;
    if (origin && origin !== baseUrl(request, config)) {
      return respond(response, 403, { error: "Cross-origin requests are not allowed." });
    }

    if (pathname === "/api/paypal/onboard") {
      if (!config.ready) return respond(response, 503, { error: "PayPal sandbox credentials and platform merchant ID are not configured." });
      const token = crypto.randomBytes(32).toString("hex");
      const sessionHash = hashSession(token);
      const state = crypto.randomBytes(24).toString("hex");
      store.onboardingStates = store.onboardingStates.filter((entry) => entry.expiresAt > Date.now());
      store.onboardingStates.push({ state, sessionHash, expiresAt: Date.now() + 15 * 60 * 1000 });
      persist();

      try {
        const callback = `${baseUrl(request, config)}/api/paypal/onboard/return?state=${encodeURIComponent(state)}`;
        const referral = await paypalRequest(config, fetchImpl, "/v2/customer/partner-referrals", {
          method: "POST",
          body: JSON.stringify({
            tracking_id: state,
            products: ["PPCP_STANDARD"],
            legal_consents: [{ type: "SHARE_DATA_CONSENT", granted: true }],
            partner_config_override: {
              return_url: callback,
              return_url_description: "Return to ScrapScout after connecting PayPal."
            },
            operations: [{
              operation: "API_INTEGRATION",
              api_integration_preference: {
                rest_api_integration: {
                  integration_method: "PAYPAL",
                  integration_type: "THIRD_PARTY",
                  third_party_details: { features: ["PAYMENT", "REFUND", "PARTNER_FEE"] }
                }
              }
            }]
          })
        });
        const action = Array.isArray(referral.links) && referral.links.find((link) => link.rel === "action_url");
        if (!action || !action.href) throw new Error("PayPal did not return a seller onboarding link.");
        return respond(response, 200, { url: action.href }, { "Set-Cookie": makeCookie(token, request, config) });
      } catch (error) {
        store.onboardingStates = store.onboardingStates.filter((entry) => entry.state !== state);
        persist();
        console.error("PayPal seller onboarding failed:", error.message);
        return respond(response, 502, { error: "PayPal could not start seller onboarding. Check the server logs and sandbox configuration." });
      }
    }

    if (pathname === "/api/listings") {
      let body;
      try {
        body = await readBody(request);
      } catch (error) {
        return respond(response, error.status || 400, { error: error.message });
      }
      let listing;
      try {
        listing = validateListing(body);
      } catch (error) {
        return respond(response, error.status || 400, { error: error.message });
      }
      const sellerSession = getSeller(request, store);
      if (listing.priceType === "For sale" && !sellerSession) {
        return respond(response, 403, { error: "Connect a PayPal seller account before posting a paid listing." });
      }
      const listingId = crypto.randomUUID();
      const item = {
        id: listingId,
        title: listing.title,
        category: listing.category,
        description: listing.description,
        location: listing.location,
        seller: listing.seller,
        priceType: listing.priceType,
        price: listing.priceCents / 100,
        icon: listing.category === "brass" ? "◉" : listing.category === "copper" ? "〰️" : "♻",
        tone: listing.category === "brass" ? "brass-tone" : listing.category === "copper" ? "copper-tone" : listing.category === "steel" ? "steel-tone" : "other-tone",
        distance: Number.MAX_SAFE_INTEGER,
        createdAt: Date.now(),
        sellerMerchantId: sellerSession ? sellerSession.merchantId : null,
        sold: false
      };
      store.listings.unshift(item);
      persist();
      return respond(response, 201, publicListing(item));
    }

    if (pathname === "/api/paypal/orders") {
      if (!config.ready) return respond(response, 503, { error: "PayPal sandbox is not configured on the server yet." });
      let body;
      try {
        body = await readBody(request);
      } catch (error) {
        return respond(response, error.status || 400, { error: error.message });
      }
      if (typeof body.listingId !== "string") return respond(response, 400, { error: "A listing ID is required." });
      const listing = store.listings.find((item) => item.id === body.listingId);
      if (!listing || listing.sample) return respond(response, 404, { error: "This listing is not available for purchase." });
      if (listing.sold || listing.priceType !== "For sale" || !listing.sellerMerchantId) {
        return respond(response, 409, { error: "This listing is not available for PayPal checkout." });
      }
      if (listing.reservedUntil > Date.now()) return respond(response, 409, { error: "Someone else is checking out this find. Try again shortly." });

      const reservationToken = crypto.randomUUID();
      listing.reservedOrderId = reservationToken;
      listing.reservedUntil = Date.now() + RESERVATION_MS;
      persist();
      const amountCents = priceToCents(listing.price);
      const feeCents = commissionCents(amountCents);
      const paypalRequestId = crypto.randomUUID();
      const assertion = paypalAssertion(config.clientId, listing.sellerMerchantId);
      try {
        const order = await paypalRequest(config, fetchImpl, "/v2/checkout/orders", {
          method: "POST",
          headers: {
            "PayPal-Auth-Assertion": assertion,
            "PayPal-Request-Id": paypalRequestId
          },
          body: JSON.stringify({
            intent: "CAPTURE",
            purchase_units: [{
              reference_id: listing.id,
              custom_id: listing.id,
              description: listing.title,
              amount: { currency_code: config.currency, value: formatMoney(amountCents) },
              payee: { merchant_id: listing.sellerMerchantId },
              payment_instruction: {
                disbursement_mode: "INSTANT",
                platform_fees: [{
                  amount: { currency_code: config.currency, value: formatMoney(feeCents) },
                  payee: { merchant_id: config.platformMerchantId }
                }]
              }
            }],
            application_context: {
              brand_name: "ScrapScout",
              user_action: "PAY_NOW",
              shipping_preference: "NO_SHIPPING"
            }
          })
        });
        if (!order.id || order.status !== "CREATED") throw new Error("PayPal did not create a checkout order.");
        listing.reservedOrderId = order.id;
        store.orders.push({
          id: order.id,
          listingId: listing.id,
          amountCents,
          feeCents,
          currency: config.currency,
          status: "CREATED",
          createdAt: Date.now()
        });
        persist();
        return respond(response, 201, { id: order.id });
      } catch (error) {
        if (listing.reservedOrderId === reservationToken) {
          delete listing.reservedOrderId;
          delete listing.reservedUntil;
          persist();
        }
        console.error("PayPal order creation failed:", error.message);
        return respond(response, 502, { error: "PayPal could not create the order. Please try again." });
      }
    }

    const captureMatch = pathname.match(/^\/api\/paypal\/orders\/([A-Z0-9-]+)\/capture$/i);
    if (captureMatch) {
      if (!config.ready) return respond(response, 503, { error: "PayPal sandbox is not configured on the server yet." });
      const orderId = captureMatch[1];
      const orderRecord = store.orders.find((order) => order.id === orderId);
      if (!orderRecord) return respond(response, 404, { error: "Checkout order not found." });
      if (orderRecord.status === "COMPLETED") return respond(response, 200, { status: "COMPLETED", listingId: orderRecord.listingId });
      const listing = store.listings.find((item) => item.id === orderRecord.listingId);
      if (!listing || listing.sold || listing.reservedOrderId !== orderId || listing.reservedUntil <= Date.now()) {
        return respond(response, 409, { error: "This checkout has expired or the item is no longer available." });
      }
      if (orderRecord.status === "CAPTURING") return respond(response, 409, { error: "This payment is already being processed." });
      orderRecord.status = "CAPTURING";
      persist();
      try {
        const capture = await paypalRequest(config, fetchImpl, `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
          method: "POST",
          headers: { "PayPal-Request-Id": `capture-${orderId}` },
          body: "{}"
        });
        if (capture.status !== "COMPLETED") {
          orderRecord.status = "PENDING";
          persist();
          return respond(response, 202, { status: capture.status || "PENDING", listingId: listing.id });
        }
        orderRecord.status = "COMPLETED";
        orderRecord.completedAt = Date.now();
        listing.sold = true;
        delete listing.reservedOrderId;
        delete listing.reservedUntil;
        persist();
        return respond(response, 200, { status: "COMPLETED", listingId: listing.id });
      } catch (error) {
        orderRecord.status = "CREATED";
        persist();
        console.error("PayPal capture failed:", error.message);
        return respond(response, 502, { error: "PayPal could not complete the payment. Check your PayPal activity before retrying." });
      }
    }

    if (pathname === "/api/paypal/webhook") {
      if (!config.ready || !config.webhookId) return respond(response, 503, { error: "PayPal webhook is not configured." });
      let event;
      try {
        event = await readBody(request);
      } catch (error) {
        return respond(response, error.status || 400, { error: error.message });
      }
      try {
        const headers = request.headers;
        const verification = await paypalRequest(config, fetchImpl, "/v1/notifications/verify-webhook-signature", {
          method: "POST",
          body: JSON.stringify({
            auth_algo: headers["paypal-auth-algo"],
            cert_url: headers["paypal-cert-url"],
            transmission_id: headers["paypal-transmission-id"],
            transmission_sig: headers["paypal-transmission-sig"],
            transmission_time: headers["paypal-transmission-time"],
            webhook_id: config.webhookId,
            webhook_event: event
          })
        });
        if (verification.verification_status !== "SUCCESS") {
          return respond(response, 400, { error: "PayPal webhook signature verification failed." });
        }
        if (event.event_type === "PAYMENT.CAPTURE.COMPLETED") {
          const orderId = event.resource?.supplementary_data?.related_ids?.order_id;
          const record = store.orders.find((order) => order.id === orderId);
          const listing = record && store.listings.find((item) => item.id === record.listingId);
          if (record && listing) {
            record.status = "COMPLETED";
            record.completedAt = Date.now();
            listing.sold = true;
            delete listing.reservedOrderId;
            delete listing.reservedUntil;
            persist();
          }
        }
        return respond(response, 200, { received: true });
      } catch (error) {
        console.error("PayPal webhook verification failed:", error.message);
        return respond(response, 502, { error: "PayPal webhook could not be verified." });
      }
    }

    return respond(response, 404, { error: "Not found." });
  }

  async function handleOnboardingReturn(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const state = url.searchParams.get("state");
    const merchantId = url.searchParams.get("merchantIdInPayPal");
    const consent = url.searchParams.get("consentStatus") === "true";
    const permissions = url.searchParams.get("permissionsGranted") === "true";
    const pending = store.onboardingStates.find((entry) => entry.state === state && entry.expiresAt > Date.now());
    const token = cookieValue(request, SESSION_COOKIE);
    const sessionHash = token ? hashSession(token) : "";

    if (!pending || !token || !safeEqual(pending.sessionHash, sessionHash)) {
      return redirect(response, "/?sellerConnected=failed");
    }
    store.onboardingStates = store.onboardingStates.filter((entry) => entry.state !== state);
    if (!merchantId || !consent || !permissions) {
      persist();
      return redirect(response, "/?sellerConnected=cancelled");
    }
    try {
      const integration = await paypalRequest(
        config,
        fetchImpl,
        `/v1/customer/partners/${encodeURIComponent(config.partnerId)}/merchant-integrations?tracking_id=${encodeURIComponent(state)}`
      );
      if (integration.merchant_id !== merchantId || integration.payments_receivable !== true) {
        persist();
        return redirect(response, "/?sellerConnected=failed");
      }
    } catch (error) {
      console.error("Could not verify PayPal seller account:", error.message);
      persist();
      return redirect(response, "/?sellerConnected=failed");
    }
    const seller = store.sellers.find((entry) => entry.sessionHash === sessionHash);
    if (seller) seller.merchantId = merchantId;
    else store.sellers.push({ sessionHash, merchantId, connectedAt: Date.now() });
    persist();
    return redirect(response, "/?sellerConnected=1");
  }

  function serveStatic(pathname, response) {
    const publicFiles = new Map([
      ["/", "index.html"],
      ["/index.html", "index.html"],
      ["/styles.css", "styles.css"],
      ["/app.js", "app.js"]
    ]);
    const relative = publicFiles.get(pathname);
    if (!relative) return respond(response, 404, { error: "Not found." });
    const file = path.join(ROOT, relative);
    let content;
    try {
      content = fs.readFileSync(file);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "EISDIR") return respond(response, 404, { error: "Not found." });
      throw error;
    }
    const mimeTypes = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml"
    };
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(file)] || "application/octet-stream",
      "Content-Length": content.length,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "DENY",
      "Cache-Control": "no-cache"
    });
    response.end(content);
  }

  return http.createServer((request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (request.method === "GET" && url.pathname === "/api/paypal/onboard/return") {
      return handleOnboardingReturn(request, response).catch((error) => {
        console.error("PayPal onboarding return failed:", error);
        respond(response, 500, { error: "Could not finish PayPal onboarding." });
      });
    }
    Promise.resolve(handle(request, response)).catch((error) => {
      console.error("Request failed:", error);
      if (!response.headersSent) respond(response, 500, { error: "The server could not complete this request." });
      else response.destroy(error);
    });
  });
}

if (require.main === module) {
  loadEnvironmentFile();
  const server = createServer();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, "0.0.0.0", () => {
    console.log(`ScrapScout listening on http://localhost:${port}`);
    if (!configuration().ready) {
      console.log("PayPal is not configured. Copy .env.example to .env and add sandbox credentials to enable seller onboarding and checkout.");
    }
  });
}

module.exports = {
  COMMISSION_BPS,
  commissionCents,
  configuration,
  createServer,
  paypalAssertion,
  priceToCents,
  validateListing
};
