const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  mongoose,
} = require("../../test/helpers/db");
const Classroom = require("../classroom/classroom.model");
const Template = require("./classroomTemplate.model");
const Profile = require("../profile/profile.model");
const Ledger = require("../ledger/ledger.model");
const Decision = require("../decision/decision.model");
const Challenge = require("../challenge/challenge.model");
const Outcome = require("../outcome/outcome.model");
const Worker = require("../job/lib/simulationWorker");
const openai = require("../../lib/openai");
const { rules, applyCash } = require("./economics");

test("all course cash rules apply signed period flows exactly once", () => {
  for (const [rule, terms] of Object.entries(rules)) {
    const result = Object.fromEntries(
      terms.map((t) => [t.replace(/^-/, ""), 1.23]),
    );
    applyCash(result, 50, rule);
    const delta = terms.reduce(
      (n, t) => n + (t.startsWith("-") ? -123 : 123),
      0,
    );
    assert.equal(result.cashAfter, (5000 + delta) / 100, rule);
    assert.equal(result.netCashChange, delta / 100);
  }
  const budget = {
    fundingReceived: 200,
    budgetSpent: 250,
    budgetPlanned: 10000,
    programCost: 200,
  };
  assert.equal(
    applyCash(budget, 50000, "education_administration").cashAfter,
    49950,
  );
});

test("fresh seed, common opening ledger, two rounds, retries and late enrollment", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  const id = () => new mongoose.Types.ObjectId();
  const organization = id(),
    userId = id();
  const audit = { organization, createdBy: "teacher", updatedBy: "teacher" };
  await Template.ensureAllGlobalTemplates();
  const globals = await Template.find({ organization: null });
  assert.equal(globals.length, 29);
  for (const { payload } of globals) {
    assert.equal(payload.startingCapital, 50000);
    for (const key of ["cashBefore", "cashAfter", "netCashChange"])
      assert.ok(payload.metricDefinitions.some((d) => d.key === key));
  }
  const template = await Template.copyGlobalToOrganization(
    organization,
    "teacher",
  );
  template.payload.startingCapital = 12345.67;
  template.markModified("payload");
  await template.save();
  const classroom = await Classroom.create({
    ...audit,
    name: "Fair Start",
    ownership: id(),
    prompts: template.payload.prompts,
  });
  const classroomId = classroom._id;
  await template.applyToClassroom({
    classroomId,
    organizationId: organization,
    clerkUserId: "teacher",
  });
  await Promise.all([Profile.createIndexes(), Ledger.createIndexes()]);
  const open = (user, shopName) =>
    Profile.createStore(
      classroomId,
      user,
      { studentId: String(user), shopName, storeDescription: shopName },
      organization,
      "student",
    );
  const store = await open(userId, "Fine dining");
  await open(userId, "Food truck");
  const baseline = await Profile.getStoreForSimulation(classroomId, userId);
  assert.equal(baseline["avg-selling-price-per-unit"], 16);
  assert.equal(baseline["starting-units-refrigerated"], 24);
  assert.equal(baseline.startingCapital, 12345.67);
  assert.equal(await Ledger.countDocuments({ classroomId, userId }), 1);
  await assert.rejects(
    Classroom.adminRestoreTemplateForClassroom(
      classroomId,
      organization,
      "teacher",
    ),
    /after a store has opened/,
  );
  const { updateCapital } = require("./classroomTemplate.controller");
  const change = async (org, startingCapital) => {
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.body = data;
      },
    };
    await updateCapital(
      {
        params: { templateId: template._id },
        body: { startingCapital },
        organization: { _id: org },
        clerkUser: { id: "admin" },
      },
      res,
    );
    return res;
  };
  assert.equal((await change(id(), 200)).statusCode, 404);
  assert.equal((await change(organization, -1)).statusCode, 400);
  // School copies of SCALE starter templates are read-only.
  assert.equal((await change(organization, 200)).statusCode, 404);
  const updated = await Template.findById(template._id);
  assert.equal(updated.payload.startingCapital, 12345.67);
  assert.deepEqual(
    updated.payload.operatingDefaults,
    template.payload.operatingDefaults,
  );
  t.mock.method(Ledger, "generateStudentFeedback", async ({ store }) => {
    assert.equal(store.shopName, "Food truck");
    return { status: "completed" };
  });
  let profit = 0;
  t.mock.method(openai.chat.completions, "create", async (request) => {
    assert.doesNotMatch(
      JSON.stringify(request.messages),
      /Food truck|Fine dining/i,
    );
    const content = JSON.stringify({
      sales: 10,
      revenue: 160,
      costs: 160 - profit,
      waste: 0,
      dryWaste: 0,
      refrigeratedWaste: 0,
      inventoryPurchased: 8,
      inventoryOnHand: 21,
      grossMargin: 110,
      netProfit: profit,
      cashBefore: 0,
      cashAfter: 0,
      netCashChange: 0,
      summary: "Shared conditions",
    });
    return { choices: [{ message: { content } }] };
  });
  let balance = 12345.67;
  for (const week of [1, 2]) {
    profit = week === 1 ? 100.15 : -50.35;
    const challenge = await Challenge.create({
      ...audit,
      classroomId,
      week,
      title: "Round " + week,
      isPublished: true,
      suppressNotifications: true,
    });
    const challengeId = challenge._id;
    await Outcome.create({
      ...audit,
      classroomId,
      challengeId,
      notes: "Regular demand",
      approved: true,
    });
    const defaults = await Decision.resolveDefaultVariables(
      classroomId,
      challengeId,
    );
    const decision = await Decision.createSubmission(
      classroomId,
      challengeId,
      userId,
      defaults,
      organization,
      "student",
      { studentSubmission: true },
    );
    const job = {
      ...audit,
      classroomId,
      challengeId,
      userId,
      decisionId: decision._id,
      suppressNotifications: true,
    };
    const context = await Worker.fetchJobContext(job);
    const result = await Ledger.runAISimulation(context);
    assert.equal(result.cashBefore, balance);
    balance = Math.round((balance + profit) * 100) / 100;
    assert.equal(result.cashAfter, balance);
    const entry = await Worker.writeLedgerEntry(job, result, context);
    assert.equal(entry.metrics.get("cashAfter"), balance);
    assert.equal(entry.metrics.get("inventoryOnHand"), 21);
    assert.equal(entry.metrics.get("grossMargin"), 110);
    await assert.rejects(
      Worker.writeLedgerEntry(job, result, context),
      /already exists/,
    );
    await Profile.updateStore(
      classroomId,
      userId,
      { imageUrl: "logo", storeDescription: "New menu" },
      organization,
      "student",
    );
    assert.equal(
      await Ledger.countDocuments({ profileId: store._id }),
      week + 1,
    );
  }
  const late = id();
  await open(late, "Fine dining");
  const other = await Profile.getStoreForSimulation(classroomId, late);
  assert.deepEqual({ ...other, profileId: baseline.profileId }, baseline);
  assert.equal(
    (await Ledger.findOne({ classroomId, userId: late })).metrics.get(
      "cashAfter",
    ),
    12345.67,
  );
});

test("instructor can create and configure a semester from a pre-economics organization template", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  const id = () => new mongoose.Types.ObjectId();
  const organization = id();
  const template = await Template.create({
    key: Template.GLOBAL_DEFAULT_KEY,
    label: "Supply Chain 101",
    organization,
    createdBy:"teacher",
    updatedBy:"teacher",
    payload: {
      variableDefinitionsByAppliesTo: {decision:Template.getDefaultSubmissionVariableDefinitions()},
      metricDefinitions:Template.getPizzaShopMetricDefinitions(),
      prompts:Template.getPizzaShopPrompts(),
    },
  });
  const res = {
    status(code){this.code=code;return this;},
    json(body){this.body=body;},
  };
  await require("../classroom/classroom.controller").createClass({
    body:{name:"QA",allowAnonymousJoin:false},
    organization:{_id:organization},
    user:{_id:id()},
    clerkUser:{id:"teacher"},
  },res);
  assert.equal(res.code,201,res.body.error);
  const saved=await Classroom.findById(res.body.data._id);
  assert.equal(saved.cashRule,"supply_chain");
  assert.equal(saved.startingCapital,50000);
  assert.equal(saved.operatingDefaults["avg-selling-price-per-unit"],16);
  assert.equal(saved.allowAnonymousJoin,false);
  assert.ok(await require("../metricDefinition/metricDefinition.model").exists({classroomId:saved._id,organization,key:"netCashChange"}));
  const report=await require("../classroom/semesterSetup").semesterSetup(saved);
  assert.equal(report.steps[1].done,true);
  assert.equal((await Template.findById(template._id)).payload.cashRule,undefined);
});
