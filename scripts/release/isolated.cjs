// Release tests only. The browser uses the deployed web build, but the API,
// signed fixtures and Stripe response double live only in this Node process.
// No test routes, credentials or alternate fulfillment logic in the hosted API.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");

async function start({ app, api, env, run }) {
  assert.equal(app, "https://app-dev.scalelxp.com");
  assert.equal(api, "https://api-dev.scalelxp.com");
  assert(/^[a-f0-9-]{10}$/.test(run));
  assert(env.STRIPE_SECRET_KEY?.startsWith("sk_test_"));
  assert(env.CLERK_SECRET_KEY?.startsWith("sk_test_"));
  assert(env.CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_"));
  assert(
    env.SCALE_TEST_ADMIN_ID &&
      env.SCALE_PLATFORM_ADMIN_USER_IDS?.split(",")
        .map((v) => v.trim())
        .includes(env.SCALE_TEST_ADMIN_ID),
    "Dev operator must be allowlisted",
  );
  const workspace = "qa-" + run;
  const secret = "whsec_" + randomUUID();
  Object.assign(process.env, {
    NODE_ENV: "test",
    SCALE_WORKSPACE_ID: workspace,
    SCALE_APP_HOST: app,
    SCALE_API_HOST: api,
    SPACES_BUCKET: "isolated-checkout-test",
    SPACES_ENDPOINT: "https://storage.invalid",
    SEND_EMAIL: "false",
    WORKERS_ENABLED: "false",
    OPENAI_API_KEY: "test-key",
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "6379",
    REDIS_DB: "0",
    REDIS_TLS: "false",
    CLERK_SECRET_KEY: env.CLERK_SECRET_KEY,
    CLERK_PUBLISHABLE_KEY: env.CLERK_PUBLISHABLE_KEY,
    SCALE_PLATFORM_ADMIN_USER_IDS: env.SCALE_TEST_ADMIN_ID,
    STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
    STRIPE_SEAT_PRICE_ID: env.STRIPE_SEAT_PRICE_ID,
    STRIPE_WEBHOOK_SECRET: secret,
  });
  for (const key of [
    "STRIPE_CHECKOUT_SUCCESS_URL",
    "STRIPE_CHECKOUT_CANCEL_URL",
  ])
    if (env[key]) process.env[key] = env[key];

  const db = require("../../test/helpers/db");
  assert.equal(db.mongoose.connection.readyState, 0);
  let server, queues;
  const connection = await db.setupTestDb({ replicaSet: true });
  const close = async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (queues)
      await Promise.all(
        Object.values(queues.queues).map((queue) => queue.close()),
      );
    await db.teardownTestDb();
  };
  try {
    assert(["127.0.0.1", "localhost"].includes(connection.host));
    const express = require("express");
    const routes = express();
    const localAuth = randomUUID();
    routes.use((req, res, next) => {
      if (req.get("x-release-run") !== localAuth) return res.sendStatus(403);
      next();
    });
    queues = require("../../lib/queues");
    routes.use(
      "/v1/webhooks/stripe",
      require("../../services/webhooks/stripe"),
    );
    routes.use(require("cors")({ origin: app, credentials: true }));
    routes.use(require("@clerk/express").clerkMiddleware());
    routes.use(express.json({ limit: "5mb" }));
    routes.use("/api/join", require("../../services/join"));
    routes.use("/v1", require("../../services"));
    routes.use((err, req, res, next) => {
      console.error(
        "Test API error",
        req.method,
        req.path,
        err.name,
        err.code || err.status,
      );
      res.status(err.statusCode || 500).json({ code: err.code });
    });
    await require("../../services/classroomTemplate/classroomTemplate.model").ensureAllGlobalTemplates();
    server = routes.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const client =
      require("../../services/stripe/stripe.service").getStripeClient();
    const sessions = client.checkout.sessions;
    const retrieve = sessions.retrieve.bind(sessions);
    const paid = new Map();
    // Only the status lookup for this run's explicitly fulfilled sessions
    // sees simulated data. Creation, pricing and expiration use Stripe.
    sessions.retrieve = async (id, ...args) =>
      paid.get(id) || retrieve(id, ...args);
    async function fulfill(session) {
      assert(session.id.startsWith("cs_test_") && session.livemode === false);
      assert.equal(session.metadata.scaleWorkspace, workspace);
      assert(!paid.has(session.id));
      const receipt = {
        ...session,
        status: "complete",
        payment_status: "paid",
        url: null,
      };
      const payload = JSON.stringify({
        id: "evt_fixture_" + randomUUID(),
        type: "checkout.session.completed",
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        data: { object: receipt },
      });
      const signature = client.webhooks.generateTestHeaderString({
        payload,
        secret,
      });
      paid.set(receipt.id, receipt);
      // Exercise signature verification and duplicate delivery on the real router.
      for (const duplicate of [false, true]) {
        const response = await fetch(origin + "/v1/webhooks/stripe", {
          method: "POST",
          redirect: "error",
          headers: {
            "x-release-run": localAuth,
            "content-type": "application/json",
            "stripe-signature": signature,
          },
          body: payload,
        });
        assert.equal(response.status, 200, "Test webhook rejected");
        const { received, result } = await response.json();
        assert(
          received &&
            result?.duplicate === duplicate &&
            result.record?.status === "completed",
        );
      }
    }
    async function fetchApi(route) {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, api);
      assert(!url.pathname.startsWith("/v1/webhooks"));
      return route.fetch({
        url: origin + url.pathname + url.search,
        headers: { ...request.headers(), "x-release-run": localAuth },
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 45000,
      });
    }
    return {
      workspace,
      close,
      fulfill,
      fetchApi,
      async connect(page) {
        await page.context().route(api + "/**", async (route) => {
          try {
            const response = await fetchApi(route);
            await route.fulfill({ response });
          } catch (err) {
            if (!page.isClosed())
              console.error("API forwarding failed", err.name);
            await route.abort().catch(() => {});
          }
        });
        // Keep hosted Checkout completely outside the required suite.
        await page
          .context()
          .route("https://checkout.stripe.com/**", (route) =>
            route.fulfill({ status: 200, contentType: "text/plain", body: "" }),
          );
      },
      async recover() {
        assert(
          await require("../../services/licensing/paidEnrollment").next(),
          "Expected a pending enrollment",
        );
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
module.exports = { start };
