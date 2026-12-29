const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

// Use a separate API client from the isolated SCALE server. Its reads always
// go to Stripe, including the cleanup of every unsubmitted Checkout Session.
async function checkConfiguration(stripe, priceId) {
  const price = await stripe.prices.retrieve(priceId);
  assert(
    price.id === priceId &&
      price.active &&
      price.livemode === false &&
      price.type === "one_time" &&
      price.unit_amount > 0 &&
      price.currency,
    "Invalid test seat price",
  );
  const hooks = await stripe.webhookEndpoints.list({ limit: 100 });
  assert(
    hooks.data.some(
      (h) =>
        h.status === "enabled" &&
        h.livemode === false &&
        new URL(h.url).origin === "https://webhooks-dev.scalelxp.com" &&
        /^\/v1\/webhooks\/stripe\/?$/.test(new URL(h.url).pathname) &&
        ["completed", "async_payment_succeeded", "async_payment_failed"].every(
          (n) =>
            h.enabled_events.includes("checkout.session." + n) ||
            h.enabled_events.includes("*"),
        ),
    ),
    "Missing Stripe dev webhook or event types",
  );
  return price;
}

async function checkSession(stripe, price, session, expected) {
  const { app, workspace, school, actor, item, kind, scenario } = expected;
  const student = kind !== "prepaid";
  const metadata = session.metadata;
  assert(
    session.id.startsWith("cs_test_") &&
      session.livemode === false &&
      session.status === "open" &&
      session.payment_status === "unpaid" &&
      session.mode === "payment",
  );
  assert.equal(metadata.scaleWorkspace, workspace);
  try {
    assert(
      session.url === expected.url,
      "Checkout URL does not match the Stripe session",
    );
    assert.equal(new URL(session.url).origin, "https://checkout.stripe.com");
    assert.equal(metadata.organizationId, school.id);
    assert.equal(metadata.clerkOrganizationId, school.org);
    assert.equal(metadata.purchaserUserId, actor);
    assert.equal(metadata.quantity, "1");
    assert.equal(metadata.type, student ? "student_seat" : "org_seats");
    assert.equal(
      metadata.planKey,
      student ? "student_class_pass" : "org_seats",
    );
    if (student) {
      assert.equal(metadata.classroomId, item.room);
      assert.equal(
        session.client_reference_id,
        [school.id, actor, item.room].join(":"),
      );
      assert.equal(Boolean(metadata.rosterSeatId), !scenario.endsWith("-link"));
    } else {
      assert.equal(session.client_reference_id, school.id);
      assert.equal(
        metadata.teacherId || null,
        scenario.startsWith("professor-") ? actor : null,
      );
    }
    for (const [url, action] of [
      [session.success_url, "success"],
      [session.cancel_url, "cancelled"],
    ]) {
      const dest = new URL(url);
      assert.equal(dest.origin, app);
      assert.equal(dest.searchParams.get("checkout"), action);
      if (action === "success")
        assert.equal(
          dest.searchParams.get("session_id"),
          "{CHECKOUT_SESSION_ID}",
        );
      if (student) {
        assert.equal(dest.searchParams.get("checkoutType"), "student_seat");
        assert.equal(dest.searchParams.get("orgId"), school.org);
        assert.equal(dest.searchParams.get("classroomId"), item.room);
      } else {
        assert.equal(dest.pathname, "/settings");
        if (action === "success")
          assert.equal(dest.searchParams.get("tab"), "billing");
        assert.equal(dest.searchParams.get("pool"), scenario.split("-")[0]);
      }
    }
    const lines = await stripe.checkout.sessions.listLineItems(session.id);
    assert(!lines.has_more && lines.data.length === 1);
    const [line] = lines.data;
    assert(
      line.price?.id === price.id &&
        line.quantity === 1 &&
        line.currency === price.currency &&
        line.amount_total === price.unit_amount &&
        session.amount_total === price.unit_amount &&
        session.currency === price.currency,
      "Sandbox seat price mismatch",
    );
  } finally {
    const closed = await stripe.checkout.sessions.expire(session.id);
    assert(
      closed.livemode === false &&
        closed.id === session.id &&
        closed.status === "expired" &&
        closed.payment_status === "unpaid",
      "Unable to expire sandbox order",
    );
  }
  return {
    scenario,
    kind,
    sessionHash: createHash("sha256").update(session.id).digest("hex"),
    price: true,
    metadata: true,
    redirects: true,
    expired: true,
  };
}
module.exports = { checkConfiguration, checkSession };
