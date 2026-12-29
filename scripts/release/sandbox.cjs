// Browser journeys for the deployed, isolated development application only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");
const { TOTP } = require("otpauth");
const dotenv = require("dotenv");
const { createClerkClient } = require("@clerk/backend");
const { execFileSync } = require("node:child_process");
const app = "https://app-dev.scalelxp.com",
  api = "https://api-dev.scalelxp.com";
const dir =
  process.env.SCALE_SANDBOX_DIR ||
  fs.mkdtempSync(path.join(require("node:os").tmpdir(), "scale-checkout-"));
const stateFile = path.join(dir, "progress.json");
const state = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile))
  : { run: randomUUID().slice(0, 10), schools: {}, cases: {} };
const save = () =>
  fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
const local = (file) =>
  fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
const env = {
  ...local(".env.development"),
  ...local(".env.development.local"),
  ...process.env,
};
const assertTest = () =>
  assert(
    env.CLERK_SECRET_KEY?.startsWith("sk_test_") &&
      env.CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_") &&
      env.STRIPE_SECRET_KEY?.startsWith("sk_test_"),
    "Missing test credentials",
  );
const matrix = process.argv.includes("--matrix");
const assisted = !matrix && process.env.SCALE_CHECKOUT_ASSISTED === "1";
let isolated, price;
if (matrix)
  assert(
    !fs.existsSync(stateFile),
    "Isolated suites require an empty run directory.",
  );
let browser, clerk, stripe, operator;
const report = {
  checks: [],
  checkoutMode: matrix ? "isolated" : assisted ? "operator" : "browser",
  releaseId: process.env.SCALE_RELEASE_ID,
  run: state.run,
  resumed: fs.existsSync(stateFile),
};
let stage = "preflight";
function step(name) {
  stage = name;
  console.log(name);
}
function active() {
  const dev = JSON.parse(
    execFileSync(
      "doctl",
      [
        "apps",
        "get",
        "0d285f0a-fd5b-49cf-8c1c-44ea8f1fc349",
        "--output",
        "json",
      ],
      { maxBuffer: 10000000 },
    ),
  )[0];
  const get = (k) => dev.spec.envs.find((e) => e.key === k)?.value;
  assert(
    dev.spec.name === "scalelxp-dev" &&
      !dev.in_progress_deployment &&
      dev.active_deployment.phase === "ACTIVE",
  );
  assert(
    get("SCALE_APP_HOST") === app &&
      get("SCALE_API_HOST") === api &&
      get("MONGO_DB") === "scale_dev_spring_2027" &&
      get("SEND_EMAIL") === "false",
  );
  assert(
    get("CLERK_PUBLISHABLE_KEY") === env.CLERK_PUBLISHABLE_KEY &&
      get("STRIPE_SEAT_PRICE_ID") === env.STRIPE_SEAT_PRICE_ID,
  );
  const d = dev.active_deployment;
  const components = Object.fromEntries(
    [...d.services, ...d.workers, ...d.static_sites].map((c) => [
      c.name,
      c.source_commit_hash,
    ]),
  );
  return { deployment: d.id, components };
}
async function preflight() {
  assertTest();
  report.version = active();
  if (state.version) assert.deepEqual(state.version, report.version);
  state.version = report.version;
  save();
  clerk = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey: env.CLERK_PUBLISHABLE_KEY,
  });
  stripe = new (require("stripe"))(env.STRIPE_SECRET_KEY);
  price = await require("./stripe-checks.cjs").checkConfiguration(
    stripe,
    env.STRIPE_SEAT_PRICE_ID,
  );
  if (matrix) {
    report.stripeApi = {
      sandbox: true,
      amount: price.unit_amount,
      currency: price.currency,
      price: true,
      webhook: true,
      sessions: [],
    };
    isolated = await require("./isolated.cjs").start({
      app,
      api,
      env,
      run: state.run,
    });
  }
  const u = await clerk.users.getUser(env.SCALE_TEST_ADMIN_ID);
  assert(
    u.twoFactorEnabled &&
      u.privateMetadata.testRun === "scale-sandbox-checkout-admin",
  );
  browser = await chromium.launch({ headless: !assisted });
}
async function pageFor(hosted = false) {
  const p = await browser.newPage({
    serviceWorkers: "block",
    viewport: { width: 1440, height: 960 },
  });
  if (isolated && !hosted) await isolated.connect(p);
  p.setDefaultTimeout(30000);
  p.setDefaultNavigationTimeout(90000);
  await p.goto(app, { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => window.Clerk?.loaded);
  assert(new URL(p.url()).origin === app);
  return p;
}
async function close(p) {
  if (!p || p.isClosed()) return;
  if (new URL(p.url()).origin === app)
    await p.evaluate(() => window.Clerk?.signOut()).catch(() => {});
  await p.context().close();
}
async function admin() {
  const p = await pageFor(true);
  const otp = new TOTP({ secret: env.SCALE_TEST_ADMIN_TOTP });
  const interval = otp.period * 1000;
  const untilNext = interval - (Date.now() % interval);
  if (
    state.lastOtpWindow === Math.floor(Date.now() / interval) ||
    untilNext < 4000
  )
    await p.waitForTimeout(untilNext + 1200);
  state.lastOtpWindow = Math.floor(Date.now() / interval);
  save();
  const result = await p.evaluate(
    async ({ identifier, password, code }) => {
      let sign = await window.Clerk.client.signIn.create({
        identifier,
        password,
      });
      if (sign.status !== "needs_second_factor") return "MFA required";
      sign = await sign.attemptSecondFactor({ strategy: "totp", code });
      if (sign.status === "complete")
        await window.Clerk.setActive({ session: sign.createdSessionId });
      return sign.status;
    },
    {
      identifier: env.SCALE_TEST_ADMIN_EMAIL,
      password: env.SCALE_TEST_ADMIN_PASSWORD,
      code: otp.generate(),
    },
  );
  assert.equal(result, "complete");
  await p.goto(app + "/platform");
  await p.getByLabel("School name", { exact: true }).waitFor();
  if (isolated) {
    assert.equal((await call(p, "/auth/me")).platformAdmin, true);
    report.devMfa = true;
    await isolated.connect(p);
  }
  return p;
}
const cohort = env.SCALE_SANDBOX_COHORT || state.run;
assert(/^[a-f0-9]{8}-[0-9a-f]$/.test(cohort), "Invalid synthetic user cohort");
function email(label) {
  return "scale-" + cohort + "-" + label + "+clerk_test@example.com";
}
async function userFor(label) {
  const address = email(label);
  const existing = (await clerk.users.getUserList({ emailAddress: [address] }))
    .data[0];
  const user =
    existing ||
    (await clerk.users.createUser({
      emailAddress: [address],
      firstName: "Sandbox",
      lastName: "Tester",
      skipPasswordRequirement: true,
      skipPasswordChecks: true,
      privateMetadata: { testRun: cohort },
    }));
  assert(
    user.privateMetadata.testRun === cohort &&
      user.id !== env.SCALE_TEST_ADMIN_ID,
  );
  assert.equal(user.primaryEmailAddress?.emailAddress, address);
  return user;
}
async function login(user, org = null) {
  assert(
    user.privateMetadata.testRun === cohort &&
      user.id !== env.SCALE_TEST_ADMIN_ID,
  );
  const p = await pageFor();
  const ticket = await clerk.signInTokens.createSignInToken({
    userId: user.id,
    expiresInSeconds: 60,
  });
  await p.evaluate(
    async ({ ticket, org }) => {
      const c = window.Clerk;
      const sign = await c.client.signIn.create({ strategy: "ticket", ticket });
      if (sign.status !== "complete") throw Error("Incomplete test sign-in");
      await c.setActive({
        session: sign.createdSessionId,
        ...(org !== undefined && { organization: org }),
      });
    },
    { ticket: ticket.token, org },
  );
  await p.waitForFunction((uid) => window.Clerk?.user?.id === uid, user.id);
  return p;
}
async function call(page, route, room, body, method = body ? "POST" : "GET") {
  assert(new URL(page.url()).origin === app);
  await page.waitForFunction(
    () => window.Clerk?.loaded && window.Clerk.session != null,
  );
  const { ok, status, json } = await page.evaluate(
    async ({ url, room, body, method }) => {
      const jwt = await window.Clerk.session.getToken({ skipCache: true });
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: "Bearer " + jwt,
          "Content-Type": "application/json",
          ...(room && { "x-classroom": room }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return {
        ok: response.ok,
        status: response.status,
        json: await response.json().catch(() => ({})),
      };
    },
    { url: api + "/v1" + route, room, body, method },
  );
  if (!ok)
    throw Error(
      method +
        " " +
        route.split("?")[0] +
        " returned " +
        status +
        " " +
        (json.code || ""),
    );
  return route === "/auth/me" ? json : json.data;
}
async function clickPost(page, button, route) {
  // A navigation can discard Chromium's response buffer immediately. Capture
  // the actual response before releasing it unchanged to the browser.
  const url = api + "/v1" + route;
  let resolve, reject;
  const answer = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const observe = async (req) => {
    if (req.request().method() !== "POST") return req.fallback();
    try {
      const response = isolated
        ? await isolated.fetchApi(req)
        : await req.fetch({ maxRetries: 0 });
      const body = await response.json();
      await req.fulfill({ response });
      if (!response.ok())
        throw Error(
          "POST " +
            route +
            " HTTP " +
            response.status() +
            " " +
            (body.code || ""),
        );
      resolve(body.data);
    } catch (error) {
      reject(error);
    }
  };
  await page.route(url, observe);
  const timer = setTimeout(
    () => reject(Error("No response for " + route)),
    30000,
  );
  try {
    const [data] = await Promise.all([answer, button.click()]);
    return data;
  } finally {
    clearTimeout(timer);
    await page.unroute(url, observe);
  }
}
async function teacherFor(mode) {
  step("Prepare " + mode + " teacher identity");
  const label = mode + "-teacher";
  const user = await userFor(label);
  let school = state.schools[mode];
  if (!school) {
    step("Create " + mode + " school via platform");
    await operator.goto(app + "/platform");
    const schoolName = "Checkout QA " + state.run + " " + mode;
    await operator.getByLabel("School name", { exact: true }).fill(schoolName);
    await operator.getByLabel("Funding for new classrooms").selectOption(mode);
    const found = (await call(operator, "/platform/organizations")).find(
      (o) => o.name === schoolName,
    );
    const data =
      found ||
      (await clickPost(
        operator,
        operator.getByRole("button", { name: "Create school" }),
        "/platform/organizations",
      ));
    assert(data.fundingMode === mode && data.clerkOrganizationId);
    if (isolated && !found)
      temporarySchools.set(data.clerkOrganizationId, schoolName);
    school = state.schools[mode] = {
      id: data._id,
      org: data.clerkOrganizationId,
      name: schoolName,
    };
    save();
  }
  if (!school.invited) {
    step("Invite " + mode + " teacher");
    await operator.goto(app + "/platform?school=" + school.id);
    await operator.getByLabel("Teacher email").fill(email(label));
    await clickPost(
      operator,
      operator.getByRole("button", { name: "Invite teacher" }),
      "/platform/organizations/" + school.id + "/invitations",
    );
    school.invited = true;
    save();
  }
  step("Accept teacher invitation for " + mode);
  const joined = async () =>
    (
      await clerk.organizations.getOrganizationMembershipList({
        organizationId: school.org,
        userId: [user.id],
      })
    ).data.some(
      (m) =>
        m.publicUserData?.userId === user.id &&
        m.privateMetadata?.scaleTeacherOrganization === school.org,
    );
  if (!(await joined())) {
    const p = await login(user);
    await p.evaluate(async (org) => {
      const { data } = await window.Clerk.user.getOrganizationInvitations();
      const invite = data.find(
        (x) => x.publicOrganizationData.id === org && x.status === "pending",
      );
      if (!invite) throw Error("Missing test invitation");
      await invite.accept();
    }, school.org);
    await eventually(joined, "approved teacher membership");
    await close(p);
  }
  return login(user, school.org);
}
async function createRoom(teacher, mode, route, item) {
  const name = "QA " + state.run + " " + mode + " " + route;
  if (!item.room) {
    step("New classroom " + mode + " / " + route);
    await teacher.goto(app + "/classrooms/new");
    const next = teacher
      .locator("button")
      .filter({ hasText: /^Continue$/ })
      .last();
    step("Select template " + mode);
    await next.waitFor({ state: "attached" });

    await next.click();
    step("Name classroom");
    await teacher.getByPlaceholder(/e.g. Supply Chain/).fill(name);
    await next.click();
    step("Configure access " + route);
    if (route !== "link")
      await teacher.getByRole("button", { name: /Roster \+ link/ }).click();
    else {
      await teacher.getByRole("button", { name: /Invitation link/ }).click();
      await teacher.locator("#newAllowAnonymousJoin").check();
    }
    await next.click();
    step("Launch classroom");
    const c = await clickPost(
      teacher,
      teacher.getByRole("button", { name: "Create & Launch Classroom" }),
      "/admin/class",
    );
    assert(
      c.name === name &&
        c.fundingMode === mode &&
        c.allowAnonymousJoin === (route === "link"),
    );
    item.room = c._id;
    item.name = c.name;
    save();
    await teacher.waitForURL("**/classroom/" + item.room + "*");
  }
  return item.room;
}
// Only dispose of synthetic schools created by this invocation. Reusable
// identities and schools belonging to hosted tests are never removed.
const temporarySchools = new Map();
async function cleanSchools() {
  for (const [organizationId, name] of temporarySchools) {
    const school = await clerk.organizations.getOrganization({
      organizationId,
    });
    assert(
      isolated &&
        school.id === organizationId &&
        school.name === name &&
        school.privateMetadata?.scaleWorkspace === isolated.workspace,
      "Test organization no longer matches this run",
    );
    const members = await clerk.organizations.getOrganizationMembershipList({
      organizationId,
      limit: 100,
    });
    assert(
      members.totalCount === members.data.length &&
        members.data.every(
          (m) =>
            m.publicUserData?.identifier?.startsWith("scale-" + cohort + "-") &&
            m.publicUserData.identifier.endsWith("+clerk_test@example.com"),
        ),
      "School contains unexpected members. Leaving it intact.",
    );
    await clerk.organizations.deleteOrganization(organizationId);
    temporarySchools.delete(organizationId);
  }
}
async function main() {
  console.log("Run", state.run, "directory", dir);
  await preflight();
  step("Platform sign-in with MFA");
  operator = await admin();
  // A single school at a time keeps the test instance within Clerk's
  // request limits. Exhaust each seat before adding the next one.
  for (const mode of ["student", "professor", "shared"]) {
    const teacher = await teacherFor(mode);
    for (const route of ["link", "email", "id"]) {
      const key = mode + "-" + route;
      const item = (state.cases[key] ||= {});
      await createRoom(teacher, mode, route, item);
      await exercise(teacher, mode, route, item);
    }
    if (mode === "shared") await multipleSchools(teacher);
    await close(teacher);
  }
  await close(operator);
  await cleanSchools();
  assert.deepEqual(report.version, active());
  assert.equal(report.checks.length, 9);
  fs.writeFileSync(
    path.join(dir, "verified.json"),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
}
main()
  .catch(async (error) => {
    console.error(
      "Blocked at",
      stage,
      error.name,
      error.errors?.[0]?.code || "",
      (error.message || "")
        .split("\n")
        .slice(-6)
        .join(" ")
        .replace(/https?:\/\/\S+/g, "[URL]")
        .replace(/[a-zA-Z0-9_@.+-]{21,}/g, "[filtered]")
        .slice(0, 290),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await browser?.close();
      await cleanSchools();
    } finally {
      await isolated?.close();
    }
  });

async function eventually(fn, label, ms = 60000) {
  const end = Date.now() + ms;
  do {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 1600));
  } while (Date.now() < end);
  throw Error("Timed out: " + label);
}
async function pay(page, button, type, item, skipReturn = false) {
  const key =
    type === "org"
      ? "prepaidCheckout"
      : skipReturn
        ? "interruptedCheckout"
        : "learnerCheckout";
  const actor = isolated ? (await call(page, "/auth/me")).user._id : null;
  const data = await clickPost(
    page,
    button,
    "/licensing/" + type + "/checkout",
  );
  assert(data.sessionId?.startsWith("cs_test_"));
  const session = await stripe.checkout.sessions.retrieve(data.sessionId);
  if (isolated) {
    const scenario = item.scenario,
      school = state.schools[scenario.split("-")[0]];
    const kind = skipReturn
      ? "interrupted"
      : item === state.extra
        ? "switch"
        : type === "org"
          ? "prepaid"
          : "student";
    step("Verify Stripe sandbox API " + scenario + " " + kind);
    const proof = await require("./stripe-checks.cjs").checkSession(
      stripe,
      price,
      session,
      {
        app,
        workspace: isolated.workspace,
        actor,
        url: data.checkoutUrl,
        item,
        kind,
        school,
        scenario,
      },
    );
    await page.waitForURL(
      (url) =>
        url.origin === "https://checkout.stripe.com" &&
        url.pathname === new URL(session.url).pathname,
      { waitUntil: "commit" },
    );
    if (skipReturn) await page.context().close();
    step("Simulate signed payment and replay " + scenario + " " + kind);
    await isolated.fulfill(session);
    report.stripeApi.sessions.push({
      ...proof,
      fulfilled: true,
      replayed: true,
    });
    item[key] = session.id;
    save();
    if (skipReturn) {
      await isolated.recover();
      return;
    }
    await page.goto(
      session.success_url.replace("{CHECKOUT_SESSION_ID}", session.id),
      { waitUntil: "domcontentloaded" },
    );
    return;
  }
  assert(
    !session.livemode &&
      session.status === "open" &&
      session.url === data.checkoutUrl,
  );
  assert(new URL(session.success_url).origin === app);
  assert(
    session.metadata.type === (type === "org" ? "org_seats" : "student_seat"),
  );
  assert.equal(session.metadata.quantity, "1");
  const lines = await stripe.checkout.sessions.listLineItems(session.id);
  assert(
    lines.data.length === 1 &&
      lines.data[0].price.id === env.STRIPE_SEAT_PRICE_ID &&
      lines.data[0].quantity === 1,
  );
  if (type === "student") assert.equal(session.metadata.classroomId, item.room);
  else {
    assert.equal(session.metadata.organizationId, item.schoolId);
    assert.equal(session.metadata.teacherId || null, item.teacherId || null);
  }
  assert(
    !item[key] || item[key] === session.id,
    "Refusing a second purchase for the same test",
  );
  item[key] = session.id;
  save();
  // Hosted Checkout may keep optional subresources loading. Verify the
  // actual origin and wait for the interactive card controls below.
  step("Open hosted Stripe Checkout for " + type);
  await page.waitForURL("https://checkout.stripe.com/**", {
    waitUntil: "commit",
  });
  if (skipReturn) await page.route(app + "/**", (r) => r.abort());
  if (assisted) {
    step("Complete the displayed sandbox checkout with a Stripe test card");
    await page.bringToFront();
  } else {
    await submitTestCard(page);
  }
  await eventually(
    async () => {
      const current = await stripe.checkout.sessions.retrieve(session.id);
      assert(
        !current.livemode && current.status !== "expired",
        "Sandbox checkout expired",
      );
      return current.payment_status === "paid" && current.status === "complete";
    },
    "Stripe test confirmation",
    assisted ? 300000 : 90000,
  );
  if (skipReturn) {
    await page.context().close();
    return;
  }
  step("Return to SCALE from " + type + " checkout");
  await page.waitForURL((url) => url.origin === app, {
    waitUntil: "commit",
  });
}
async function submitTestCard(page) {
  // Test-mode hosted Checkout, never a live payment or a saved customer card.
  let form;
  await eventually(
    async () => {
      for (const frame of page.frames()) {
        if (!/^https:\/\/(js|checkout)\.stripe\.com\//.test(frame.url()))
          continue;
        if (
          await frame
            .locator("#cardNumber,#payment-numberInput")
            .first()
            .isVisible()
        ) {
          form = frame;
          return true;
        }
        const card = frame.getByText("Card", { exact: true }).first();
        if (await card.isVisible()) {
          await card.click();
          form = frame;
          return true;
        }
      }
    },
    "Hosted card option",
    60000,
  );
  const field = (selector) => form.locator(selector).first();
  const number = field("#cardNumber,#payment-numberInput");
  const expiry = field("#cardExpiry,#payment-expiryInput");
  const cvc = field("#cardCvc,#payment-cvcInput");
  await number.fill("4242424242424242");
  await expiry.fill("1234");
  await cvc.fill("123");
  const name = field("#billingName,#payment-nameInput");
  const postal = field("#billingPostalCode,#payment-postalCodeInput");
  await name.fill("Sandbox Tester");
  if (await field("#billingAddressLine1").isVisible())
    await field("#billingAddressLine1").fill("123 Test Road");
  if (await field("#billingLocality").isVisible())
    await field("#billingLocality").fill("Bentonville");
  if (await field("#billingAdministrativeArea").isVisible())
    await field("#billingAdministrativeArea").selectOption("AR");
  await postal.fill("72712");
  await postal.blur();
  const saveCard = field("#payment-linkOptInInput,#enableStripePass");
  if ((await saveCard.count()) && (await saveCard.isChecked()))
    await saveCard.uncheck();
  await field("#payment-linkMobilePhoneInput").waitFor({ state: "hidden" });
  // Hosted Checkout renders fields asynchronously. Check the final values
  // and ready state before the one submission. Never retry a payment click.
  const submit = field(
    '[data-testid="payment-form-submit-button"]:visible,button[type="submit"]:visible',
  );
  await submit.waitFor({ state: "visible" });
  const digits = async (input) => (await input.inputValue()).replace(/\D/g, "");
  await eventually(
    async () =>
      (await digits(number)) === "4242424242424242" &&
      (await digits(expiry)) === "1234" &&
      (await digits(cvc)) === "123" &&
      (await name.inputValue()) === "Sandbox Tester" &&
      (await digits(postal)) === "72712" &&
      (await submit.isEnabled()) &&
      (!(await saveCard.count()) || !(await saveCard.isChecked())),
    "Valid sandbox card form",
    15000,
  );
  let requested = false;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() === "POST" &&
      url.hostname === "api.stripe.com" &&
      url.pathname.endsWith("/confirm")
    )
      requested = true;
  });
  await submit.click();
  step("Wait for Stripe to confirm the sandbox order");
  await page.waitForTimeout(4000);
  if (!requested && new URL(page.url()).hostname === "checkout.stripe.com") {
    console.log("Waiting for hosted form submission");
  }
}
async function exercise(teacher, mode, route, item) {
  const key = mode + "-" + route,
    room = item.room,
    org = state.schools[mode].org;
  item.scenario = key;
  const people = [
    ...(mode === "student" ? [] : ["prepaid"]),
    "paid",
    ...(key === "student-link" ? ["interrupt"] : []),
  ];
  const summary = () => call(teacher, "/licensing/summary", room);
  const count = async () =>
    (await summary()).classroomUsage.find((c) => c.classroomId === room)
      ?.claimedSeats;
  if (route !== "link" && !item.roster) {
    step("Roster " + key);
    const endpoint = "/licensing/classrooms/" + room + "/roster-import";
    const rows = people.map((label) => ({
      email: email(key + "-" + label + (route === "id" ? "-school" : "")),
      studentId: "QA-" + key + "-" + label,
      firstName: "Sandbox",
      lastName: "Tester",
    }));
    const plan = await call(teacher, endpoint + "/preview", room, { rows });
    assert(plan.digest && plan.rows.every((r) => !r.problem));
    await call(teacher, endpoint, room, { rows, digest: plan.digest });
    item.roster = true;
    save();
  }
  if (!item.challenge) {
    step("Publish " + key);
    const title = "Welcome " + item.name;
    const prior = (
      await call(teacher, "/admin/challenges?classroomId=" + room, room)
    ).find((c) => c.title === title);
    const challenge =
      prior ||
      (await call(teacher, "/admin/challenges", room, {
        classroomId: room,
        title,
        description:
          "Plan the first week of inventory for your business. Decide what to order for a busy weekend.",
        publishMode: "MANUAL",
        automationMode: "MANUAL",
        feedbackReleaseMode: "MANUAL",
        simulationMode: "direct",
        variables: {},
      }));
    if (!challenge.isPublished)
      await call(
        teacher,
        "/admin/challenges/" + challenge._id + "/publish",
        room,
        {},
      );
    item.challenge = challenge._id;
    save();
  }
  if (mode !== "student" && !item.credited) {
    step("Purchase one " + mode + " seat for " + key);
    const account = (await summary()).orgSeatSummary;
    if (item.prepaidCheckout) {
      const existing = await stripe.checkout.sessions.retrieve(
        item.prepaidCheckout,
      );
      assert(
        !existing.livemode &&
          existing.payment_status === "paid" &&
          existing.metadata.organizationId === state.schools[mode].id,
      );
      report.resumed = true;
    } else {
      assert.equal(account.remainingSeats, 0);
      item.startSeats = account.totalSeats;
      save();
      item.schoolId = state.schools[mode].id;
      item.teacherId =
        mode === "professor"
          ? (await call(teacher, "/auth/me")).user._id
          : null;
      await teacher.goto(app + "/settings?tab=billing&pool=" + mode);
      await teacher.getByRole("spinbutton", { name: "Quantity" }).fill("1");
      await pay(
        teacher,
        teacher.getByRole("button", { name: "Purchase Seats" }),
        "org",
        item,
      );
    }
    await eventually(
      async () => (await summary()).orgSeatSummary.remainingSeats === 1,
      "seat credited",
    );
    assert.equal(
      (await summary()).orgSeatSummary.totalSeats,
      item.startSeats + 1,
    );
    assert.equal(
      (
        await call(
          teacher,
          "/licensing/org/checkout-status?sessionId=" + item.prepaidCheckout,
        )
      ).status,
      "completed",
    );
    item.credited = true;
    save();
  }
  for (const [i, label] of people.entries()) {
    if (item[label]) continue;
    const user = await userFor(key + "-" + label);
    let p = await login(user);
    step("Join " + key + " " + label);
    const url = new URL(app + "/join");
    url.searchParams.set("orgId", org);
    url.searchParams.set("classroomId", room);
    const priorId =
      label === "interrupt"
        ? item.interruptedCheckout
        : label === "paid"
          ? item.learnerCheckout
          : null;
    const previous = priorId
      ? await stripe.checkout.sessions.retrieve(priorId)
      : null;
    if (previous?.payment_status === "paid") {
      assert(
        !previous.livemode &&
          previous.metadata.classroomId === room &&
          new URL(previous.success_url).origin === app,
      );
      report.resumed = true;
      if (label === "interrupt") await close(p);
      else
        await p.goto(
          previous.success_url.replace("{CHECKOUT_SESSION_ID}", previous.id),
        );
    } else {
      await p.goto(url.href);
      if (route === "id") {
        await p.getByPlaceholder("Student ID").fill("QA-" + key + "-" + label);
        await p.getByRole("button", { name: "Submit", exact: true }).click();
      }
      if (label !== "prepaid") {
        const buy = p.getByRole("button", { name: /Buy my pass/ });
        await buy.waitFor();
        assert.equal(await count(), i);
        step("Stripe " + key + " " + label);
        await pay(p, buy, "student", item, label === "interrupt");
      }
    }
    if (label === "interrupt") {
      await eventually(
        async () => (await count()) === i + 1,
        "server enrollment before sign-in",
      );
      const rows = await call(
        teacher,
        "/enrollment/admin/class/" + room + "/roster",
        room,
      );
      assert.equal(rows.filter((r) => r.clerkUserId === user.id).length, 1);
      p = await login(user, null);
      await p.goto(app);
      await p.getByRole("button", { name: item.name, exact: true }).click();
      await arrived(p, item, org);
      await p.goto(url.href);
      await arrived(p, item, org);
      report.interrupted = true;
    } else {
      step("Verify arrival " + key + " " + label);
      await arrived(p, item, org);
    }
    step("Check dashboard " + key + " " + label);
    const lessons = await call(
      p,
      "/student/class/" + room + "/dashboard",
      room,
    );
    assert.equal(lessons.activeScenario?.id, item.challenge);
    step("Check enrollment " + key + " " + label);
    const classes = await call(p, "/enrollment/my-classes");
    assert.equal(classes.filter((c) => (c.id || c._id) === room).length, 1);
    step("Check access " + key + " " + label);
    const passes = (await call(p, "/licensing/student/access")).filter(
      (s) => s.classroomId?._id === room,
    );
    assert.equal(passes.length, 1);
    assert.equal(passes[0].status, "active");
    if (label !== "prepaid") {
      assert.equal(passes[0].source, "stripe_student");
      const id =
        label === "interrupt" ? item.interruptedCheckout : item.learnerCheckout;
      const confirmed = await call(
        p,
        "/licensing/student/checkout-status?sessionId=" + id,
      );
      assert(
        confirmed.status === "completed" &&
          confirmed.enrollmentState === "enrolled" &&
          confirmed.classroomId === room &&
          confirmed.orgId === org,
      );
    } else assert.notEqual(passes[0].source, "stripe_student");
    step("Check roster " + key + " " + label);
    const roster = await call(
      teacher,
      "/enrollment/admin/class/" + room + "/roster",
      room,
    );
    assert.equal(roster.length, i + 1);
    assert.equal(
      roster.filter((r) => r.clerkUserId === user.id && r.role === "member")
        .length,
      1,
    );
    if (route !== "link")
      assert(
        roster.some(
          (r) =>
            r.clerkUserId === user.id &&
            r.studentId === "QA-" + key + "-" + label,
        ),
      );
    assert.equal(await count(), i + 1);
    const account = await summary();
    if (mode !== "student") {
      assert.equal(account.orgSeatSummary.remainingSeats, 0);
      assert.equal(account.orgSeatSummary.usedSeats, item.startSeats + 1);
    }
    await close(p);
    item[label] = true;
    save();
  }
  report.checks.push({
    key,
    students: people.length,
    arrival: true,
    challenge: true,
    roster: true,
    balance: true,
  });
  console.log("PASS", key);
}

async function arrived(page, item, org) {
  await page
    .locator(".classroom-switcher-name")
    .filter({ hasText: item.name })
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 65000 });
  const me = await call(page, "/auth/me");
  assert.equal(me.activeClassroom?._id, item.room);
  assert.equal(me.organization.id, org);
}

async function multipleSchools(teacher) {
  step("Return from checkout while a different school is active");
  const from = state.cases["student-link"],
    to = state.cases["shared-link"];
  const oldOrg = state.schools.student.org,
    newOrg = state.schools.shared.org;
  const user = await userFor("student-link-paid");
  const page = await login(user, oldOrg);
  await page.goto(app + "/classrooms/" + from.room);
  await arrived(page, from, oldOrg);
  await page.goto(app + "/join?orgId=" + newOrg + "&classroomId=" + to.room);
  const extra = (state.extra ||= { room: to.room, scenario: "shared-link" });
  await pay(
    page,
    page.getByRole("button", { name: /Buy my pass/ }),
    "student",
    extra,
  );
  await arrived(page, to, newOrg);
  const lesson = await call(
    page,
    "/student/class/" + to.room + "/dashboard",
    to.room,
  );
  assert.equal(lesson.activeScenario?.id, to.challenge);
  const roster = await call(
    teacher,
    "/enrollment/admin/class/" + to.room + "/roster",
    to.room,
  );
  assert.equal(roster.filter((row) => row.clerkUserId === user.id).length, 1);
  assert.equal(
    (await call(teacher, "/licensing/summary", to.room)).orgSeatSummary
      .remainingSeats,
    0,
  );
  await close(page);
  step("Find both classrooms after fresh sign-in at the previous school");
  const again = await login(user, oldOrg);
  await again.goto(app + "/join-organization");
  await again.getByRole("button", { name: from.name, exact: true }).waitFor();
  await again.getByRole("button", { name: to.name, exact: true }).click();
  await arrived(again, to, newOrg);
  await close(again);
  report.multipleSchools = true;
  console.log("PASS multiple schools");
}
