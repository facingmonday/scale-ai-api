const { round2 } = require("../../lib/number-utils");
const rules = {
  supply_chain: ["netProfit"],
  marketing: ["campaignReceipts", "-adSpend"],
  digital_marketing: ["campaignReceipts", "-adSpend"],
  entrepreneurship: ["netProfit"],
  intro_to_business: ["profit"],
  accounting: ["cashFlow"],
  finance: ["freeCashFlow"],
  personal_finance: ["monthlyCashFlow"],
  economics: ["profit"],
  operations_management: ["netProfit"],
  logistics: ["profit"],
  hospitality_management: ["netProfit"],
  event_management: ["netProfit"],
  agribusiness: ["profit"],
  environmental_science: ["fundingReceived", "-operatingCost"],
  public_administration: ["taxRevenue", "grantFunding", "-budgetSpent"],
  civics_government: ["taxRevenue", "-publicSpending"],
  healthcare_administration: ["revenue", "-operatingCosts"],
  public_health: ["fundingReceived", "-programCost"],
  project_management: ["fundingReceived", "-budgetSpent"],
  software_development: [
    "fundingReceived",
    "-developmentCost",
    "-infrastructureCost",
  ],
  cybersecurity: ["fundingReceived", "-securitySpend", "-recoveryCost"],
  human_resources: [
    "fundingReceived",
    "-payrollCost",
    "-benefitsCost",
    "-trainingCost",
    "-recruitingCost",
  ],
  education_administration: ["fundingReceived", "-budgetSpent"],
  nonprofit_management: [
    "donationsReceived",
    "grantFunding",
    "-programExpenses",
    "-operatingExpenses",
    "-fundraisingCost",
  ],
  construction_management: ["fundingReceived", "-periodCost"],
  manufacturing: ["netProfit"],
  real_estate: ["cashFlow"],
  media_content_creation: ["profit"],
};

const descriptions = {
  campaignReceipts:
    "Cash received from attributable campaign conversions this period. Use adSpend times returnOnAdSpend when available.",
  fundingReceived:
    "New cash actually received this period only. Exclude planned budgets, existing allocations and opening capital. Zero absent new funding.",
  securitySpend:
    "Actual prevention and security spending this period excluding recovery costs and unused budget.",
  periodCost:
    "Construction expenditures this period only, including labor and subcontractors. Exclude all previous periods.",
  cashBefore: "Opening cash carried forward from the preceding closing cash.",
  cashAfter: "Closing cash equals opening cash plus net cash change.",
  netCashChange: "Net cash movement for this period.",
};
const balances = ["cash", "cashBalance", "cashOnHand", "checkingBalance"];
function configureEconomics(key, definitions, operatingDefaults = {}) {
  const cashRule = key.replace(/^default_/, "").replace(/_101$/, "");
  const terms = rules[cashRule];
  if (!terms) throw new Error("Missing course cash rule: " + key);
  const metrics = definitions.map((d) => ({ ...d }));
  const keys = terms.map((t) => t.replace(/^-/, ""));
  for (const name of [...keys, "cashBefore", "netCashChange", "cashAfter"]) {
    let metric = metrics.find((d) => d.key === name);
    if (!metric) {
      if (!descriptions[name]) throw new Error("Unknown cash input: " + name);
      metric = {
        key: name,
        label: name
          .replace(/([A-Z])/g, " $1")
          .replace(/^./, (c) => c.toUpperCase()),
        description: descriptions[name],
        dataType: "number",
        aggregation: ["cashBefore", "cashAfter"].includes(name)
          ? "last"
          : "sum",
        displayIn: {
          table: true,
          kpi: name === "cashAfter",
          chart: name === "cashAfter",
          leaderboard: false,
          detail: true,
        },
        sortOrder: (metrics.length + 1) * 10,
      };
      metrics.push(metric);
    }
    metric.format = "currency";
    if (descriptions[name]) metric.aiPromptRule = descriptions[name];
    if (name === "netCashChange")
      metric.aiPromptRule += " Sum signed terms: " + terms.join(", ");
    if (keys.includes(name)) {
      metric.aiPromptRule =
        (metric.aiPromptRule || metric.description) +
        " Currency for this period only. Use actual receipts or expenditures, never cumulative totals. Count each transaction once across " +
        keys.join(", ") +
        ". Include component costs in totals where applicable.";
    }
  }
  for (const metric of metrics) {
    if (balances.includes(metric.key))
      Object.assign(metric, {
        format: "currency",
        aggregation: "last",
        aiPromptRule: "Same as cashAfter.",
      });
  }
  return {
    startingCapital: 50000,
    operatingDefaults,
    cashRule,
    metricDefinitions: metrics,
  };
}
function applyCash(result, previous, rule) {
  const terms = rules[rule];
  if (!Array.isArray(terms)) throw new Error("Unknown classroom cash rule");
  let cents = 0;
  for (const term of terms) {
    const key = term.replace(/^-/, "");
    if (!Number.isFinite(result[key]))
      throw new Error("Invalid cash input: " + key);
    cents +=
      (term.startsWith("-") ? -1 : 1) * Math.round(round2(result[key]) * 100);
  }
  result.cashBefore = round2(previous);
  result.netCashChange = cents / 100;
  result.cashAfter = (Math.round(result.cashBefore * 100) + cents) / 100;
  for (const key of balances)
    if (Object.hasOwn(result, key)) result[key] = result.cashAfter;
  return result;
}
function cashKeys(rule) {
  if (!Array.isArray(rules[rule]))
    throw new Error("Unknown classroom cash rule");
  return [
    "cashBefore",
    "netCashChange",
    "cashAfter",
    ...rules[rule].map((key) => key.replace(/^-/, "")),
  ];
}
// Only the classroom owns simulation inputs. Drop identity metadata again at
// the prompt and snapshot boundaries, including when callers supply raw records.
const identityFields = new Set([
  "studentId",
  "shopName",
  "profileId",
  "storeDescription",
  "imageUrl",
  "profileDescription",
  "currentDetails",
  "variablesDetailed",
]);
function economicInputs(profile) {
  return Object.fromEntries(
    Object.entries(profile || {}).filter(([key]) => !identityFields.has(key)),
  );
}
function sharedProfile(classroom) {
  return {
    ...classroom.operatingDefaults,
    startingCapital: classroom.startingCapital,
    cashRule: classroom.cashRule,
  };
}
module.exports = {
  economicInputs,
  cashKeys,
  rules,
  balances,
  configureEconomics,
  applyCash,
  sharedProfile,
};
