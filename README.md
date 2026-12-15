# ScrapScout

ScrapScout helps people find and pass on reusable scrap metal, materials, tools, and unwanted items. It includes PayPal Commerce Platform seller onboarding and a server-created marketplace checkout that splits an 8% commission to the platform.

## Run locally

1. Install Node.js 20 or later.
2. Copy `.env.example` to `.env`.
3. Add your PayPal sandbox client ID, secret, partner ID, and platform merchant ID to `.env`.
4. Set `APP_BASE_URL` to the public HTTPS address serving ScrapScout (use a secure tunnel for local PayPal redirects).
5. Run `npm start` and open the printed URL.

The PayPal partner-referral and platform-fee APIs require PayPal Commerce Platform partner access. The sandbox will not complete onboarding or checkout without approved partner capabilities and valid sandbox accounts. Never put the client secret in browser code or commit `.env`.

## Publish on Railway

1. Push this repository to GitHub and create a Railway project from the repository.
2. Add a Railway volume mounted at `/data`, then set `DATA_DIR=/data` in the service variables. The included `railway.json` configures the start command and health check.
3. Generate a Railway domain and set `APP_BASE_URL` to that exact HTTPS URL.
4. Keep `PAYPAL_MODE=sandbox` until partner access and the sandbox flow are verified. Add PayPal secrets as Railway service variables, not in GitHub or browser code.
5. Redeploy and check `/api/health`. Add a PayPal webhook pointing to `https://YOUR_DOMAIN/api/paypal/webhook` after creating it in the PayPal dashboard.

Railway CLI deployment requires a Railway account login. A persistent volume is required because the app stores listing and order records in a JSON file.

## PayPal setup

- Create sandbox REST app credentials in the PayPal developer dashboard.
- Configure the platform partner ID and the merchant ID that receives ScrapScout's fees.
- Configure `PAYPAL_PARTNER_ATTRIBUTION_ID` if PayPal supplied one.
- Register `https://YOUR_HOST/api/paypal/webhook` in PayPal and subscribe to `PAYMENT.CAPTURE.COMPLETED`; set its webhook ID in `PAYPAL_WEBHOOK_ID`.
- Test seller onboarding, buyer approval, completed capture, fee split, and webhook delivery using sandbox accounts before considering live mode.
- Switch `PAYPAL_MODE` to `live` only after PayPal approves the live platform and credentials are configured.

## Included

- Search by material, item, and location, with material filters and sorting
- Server-persisted listings in the private `.data/store.json` file
- PayPal seller onboarding before paid listings can be posted
- Server-authoritative listing price and PayPal Orders v2 checkout
- 8% platform fee split, idempotent capture, listing reservation, and verified capture webhooks
- Basic API validation and same-origin protections

The included listings are marked as samples and cannot be purchased. Free listings can be posted without connecting PayPal. This is a sandbox-ready starting point, not a fully launched marketplace: production still needs approved PayPal partner access, a public HTTPS deployment, account/identity verification and moderation, operational support, and review of applicable tax, consumer-protection, and marketplace requirements.
