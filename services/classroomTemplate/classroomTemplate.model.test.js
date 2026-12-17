const test = require("node:test");
const assert = require("node:assert/strict");
const Model = require("./classroomTemplate.model");

test("classroomTemplate.model schema has required organization field", () => {
  assert.ok(Model.schema.obj.organization !== undefined || Model.schema.paths.organization);
});

test("pizza-shop templates expose the six cumulative leaderboard metrics", () => {
  const definitions = Model.getPizzaShopMetricDefinitions();
  const leaderboardMetrics = definitions
    .filter((definition) => definition.displayIn?.leaderboard)
    .map((definition) => definition.key);

  assert.deepEqual(leaderboardMetrics, [
    "sales",
    "revenue",
    "costs",
    "waste",
    "netProfit",
    "cashAfter",
  ]);
  assert.equal(
    definitions.find((definition) => definition.isPrimaryLeaderboardMetric)?.key,
    "netProfit"
  );
  assert.equal(
    definitions.find((definition) => definition.key === "costs")
      .leaderboardSortDirection,
    "asc"
  );
  assert.equal(
    definitions.find((definition) => definition.key === "waste")
      .leaderboardSortDirection,
    "asc"
  );
});

test("pizza-shop templates include production-capacity conversion guardrails", () => {
  const prompts = Model.getPizzaShopPrompts();
  const combined = prompts.map((prompt) => prompt.content).join("\n");

  assert.match(
    combined,
    /PRODUCTION CAPACITY AND INVENTORY USAGE \(REQUIRED\)/
  );
  assert.match(
    combined,
    /availableUnitsForProduction × goodsPerUnit/
  );
  assert.match(
    combined,
    /NEVER divide available inventory units by goods-per-unit/
  );
  assert.doesNotMatch(combined, /Default consumption order:/);
});

test("all course templates have complete cash rules without replacing primary rankings", () => {
  const { configureEconomics, rules } = require("./economics");
  assert.equal(Object.keys(rules).length, 29);
  for (const course of require("./defaultTemplatesData")) {
    const config = configureEconomics(course.key,course.metrics);
    assert.equal(config.startingCapital,50000);
    for (const key of ["cashBefore","cashAfter","netCashChange"]) {
      assert.equal(config.metricDefinitions.filter(d=>d.key===key).length,1);
    }
  }
});

test("legacy built-ins resolve economics without rewriting customizations or the source", () => {
  const payload = {
    metricDefinitions: Model.getPizzaShopMetricDefinitions(),
    operatingDefaults: { "avg-selling-price-per-unit": 17 },
    startingCapital: 0,
  };
  const template = new Model({key: Model.GLOBAL_DEFAULT_KEY, payload});
  const before = structuredClone(payload);
  const result = template.validateEconomics();
  assert.equal(result.cashRule, "supply_chain");
  assert.equal(result.startingCapital, 0);
  assert.equal(result.operatingDefaults["avg-selling-price-per-unit"], 17);
  assert.equal(result.operatingDefaults["starting-units-refrigerated"], 24);
  assert.equal(result.metricDefinitions.filter(m=>m.key==="netCashChange").length,1);
  assert.deepEqual(template.payload,before);
  assert.deepEqual(template.validateEconomics(),result);
  assert.throws(()=>new Model({key:"custom",payload:{}}).validateEconomics());
});
