const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  checkConfiguration,
  checkSession,
} = require("../../scripts/release/stripe-checks.cjs");

function fixture() {
  const price = {
    id: "price_seat",
    unit_amount: 2499,
    currency: "usd",
    livemode: false,
    type: "one_time",
    active: true,
  };
  const hook = {
    url: "https://webhooks-dev.scalelxp.com/v1/webhooks/stripe",
    status: "enabled",
    livemode: false,
    enabled_events: [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.async_payment_failed",
    ],
  };
  const app = "https://app-dev.scalelxp.com";
  const expected = {
    app,
    workspace: "qa-sample",
    actor: "buyer",
    url: "https://checkout.stripe.com/checkout",
    item: { room: "room" },
    school: { id: "school", org: "org" },
    kind: "student",
    scenario: "student-id",
  };
  const session = {
    id: "cs_test_runner",
    mode: "payment",
    status: "open",
    payment_status: "unpaid",
    livemode: false,
    url: "https://checkout.stripe.com/checkout",
    currency: "usd",
    amount_total: 2499,
    client_reference_id: "school:buyer:room",
    success_url:
      app +
      "/?checkout=success&checkoutType=student_seat&orgId=org&classroomId=room&session_id={CHECKOUT_SESSION_ID}",
    cancel_url:
      app +
      "/?checkout=cancelled&checkoutType=student_seat&orgId=org&classroomId=room",
    metadata: {
      scaleWorkspace: "qa-sample",
      type: "student_seat",
      quantity: "1",
      purchaserUserId: "buyer",
      organizationId: "school",
      clerkOrganizationId: "org",
      classroomId: "room",
      planKey: "student_class_pass",
      rosterSeatId: "seat",
    },
  };
  const line = { price, quantity: 1, currency: "usd", amount_total: 2499 };
  const expired = [];
  const stripe = {
    prices: { retrieve: async () => price },
    webhookEndpoints: { list: async () => ({ data: [hook] }) },
    checkout: {
      sessions: {
        listLineItems: async () => ({ data: [line] }),
        expire: async (id) => {
          expired.push(id);
          return { ...session, id, status: "expired" };
        },
      },
    },
  };
  return {
    session,
    expected,
    price,
    line,
    hook,
    stripe,
    expired,
    check: () => checkSession(stripe, price, session, expected),
  };
}
test("release preflight requires the active test price and all dev webhook events", async () => {
  const configured = (f) => checkConfiguration(f.stripe, "price_seat");
  assert.equal((await configured(fixture())).unit_amount, 2499);
  for (const change of [
    (f) => (f.price.livemode = true),
    (f) => (f.price.active = false),
    (f) => (f.price.unit_amount = 0),
    (f) => (f.hook.status = "disabled"),
    (f) => f.hook.enabled_events.pop(),
    (f) => (f.hook.livemode = true),
    (f) => (f.hook.url = "https://webhooks.scalelxp.com/v1/webhooks/stripe"),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(configured(f));
  }
});
test("only an open, unpaid test order owned by this run may be expired", async () => {
  const f = fixture();
  const receipt = await f.check();
  assert.equal(receipt.expired, true);
  assert(!JSON.stringify(receipt).includes(f.session.id));
  assert.deepEqual(f.expired, [f.session.id]);
  for (const change of [
    (f) => (f.session.livemode = true),
    (f) => (f.session.payment_status = "paid"),
    (f) => (f.session.metadata.scaleWorkspace = "other"),
  ]) {
    const bad = fixture();
    change(bad);
    await assert.rejects(bad.check());
    assert.deepEqual(bad.expired, []);
  }
});
test("incorrect seat, roster, buyer, quantity and destination fail even with valid test credentials", async () => {
  for (const change of [
    (f) => (f.line.price = { id: "other" }),
    (f) => (f.line.quantity = 2),
    (f) => (f.expected.url = "https://unrelated.invalid"),
    (f) =>
      (f.session.cancel_url = f.session.cancel_url.replace(
        "student_seat",
        "org_seats",
      )),
    (f) => f.session.amount_total++,
    (f) => delete f.session.metadata.rosterSeatId,
    (f) => (f.session.metadata.purchaserUserId = "other"),
    (f) => (f.session.metadata.classroomId = "other"),
    (f) => (f.session.metadata.organizationId = "other"),
    (f) =>
      (f.session.success_url = f.session.success_url.replace(
        "Id=room",
        "Id=wrong",
      )),
    (f) => (f.session.cancel_url = "https://unrelated.invalid/"),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.check());
    assert.deepEqual(f.expired, [f.session.id]);
  }
});
test("prepaid success must open billing and both destinations must keep the chosen pool", async () => {
  for (const pool of ["professor", "shared"]) {
    const prepaid = () => {
      const f = fixture();
      Object.assign(f.expected, { kind: "prepaid", scenario: pool + "-link" });
      const settings = f.expected.app + "/settings?pool=" + pool;
      f.session.success_url =
        settings +
        "&checkout=success&tab=billing&session_id={CHECKOUT_SESSION_ID}";
      f.session.cancel_url = settings + "&checkout=cancelled";
      f.session.client_reference_id = "school";
      const meta = f.session.metadata;
      meta.type = meta.planKey = "org_seats";
      delete meta.classroomId;
      delete meta.rosterSeatId;
      if (pool === "professor") meta.teacherId = "buyer";
      return f;
    };
    await prepaid().check();
    for (const change of [
      (f) =>
        (f.session.success_url = f.session.success_url.replace(
          "&tab=billing",
          "",
        )),
      (f) =>
        (f.session.cancel_url = f.session.cancel_url.replace(pool, "other")),
      (f) => (f.session.metadata.teacherId = "other"),
    ]) {
      const f = prepaid();
      change(f);
      await assert.rejects(f.check());
      assert.deepEqual(f.expired, [f.session.id]);
    }
  }
});
