// Canadian Finance Wizard: savings calculations (see specs/003/spec.md).
//
// This file only does math. It never reads the page or saved data: every
// function takes values in and gives a result back, so the same inputs always
// give the same answer. It is loaded before app.js.

// These accounts have CRA contribution limits. Other types have none.
const LIMITED_TYPES = ["TFSA", "RRSP", "FHSA"];
const ACCOUNT_TYPES = ["TFSA", "RRSP", "FHSA", "Non-Registered", "GIC", "Savings"];

// At most this much unused FHSA room moves to the next year
const FHSA_MAX_CARRYFORWARD = 8000;

// The smallest and largest value allowed for each number in a scenario
const SCENARIO_LIMITS = {
  initial_pv: [0, 1000000000],
  monthly_pmt: [0, 10000000],
  years: [1, 60],
  nominal_return_pct: [-50, 50],
  mer_pct: [0, 20],
  inflation_pct: [-10, 50],
  carryforward_room: [0, 10000000],
  start_year: [2009, 2100]
};

function toCents(value) {
  return Math.round(value * 100) / 100;
}

// Returns a list of problems. An empty list means the scenario can be used.
function checkScenario(scenario) {
  const problems = Object.entries(SCENARIO_LIMITS).flatMap(([name, [min, max]]) => {
    const value = scenario[name];
    return Number.isFinite(value) && value >= min && value <= max
      ? [] : [`"${name}" must be a number from ${min} to ${max}.`];
  });
  ["years", "start_year"].forEach((name) => {
    if (Number.isFinite(scenario[name]) && !Number.isInteger(scenario[name])) {
      problems.push(`"${name}" must be a whole number.`);
    }
  });
  if (!ACCOUNT_TYPES.includes(scenario.account_type)) {
    problems.push(`"account_type" must be one of: ${ACCOUNT_TYPES.join(", ")}.`);
  }
  return problems;
}

// Find the rule for a year. Later years use the newest rule we have.
function findTaxRule(taxRules, accountType, year) {
  const rules = taxRules
    .filter((rule) => rule.account_type === accountType && rule.year <= year)
    .sort((a, b) => b.year - a.year);
  if (rules.length === 0 || !Number.isFinite(rules[0].annual_limit)) {
    throw new Error(`There is no ${accountType} limit for ${year}. Add it in Tax Rules or choose a later first year.`);
  }
  return rules[0];
}

// Simulate a savings plan month by month.
// Money that does not fit in the account's room goes to an overflow balance.
function runSimulation(scenario, taxRules) {
  const problems = checkScenario(scenario);
  if (problems.length > 0) throw new Error(problems.join(" "));

  const payment = scenario.monthly_pmt;
  const monthlyRate = (scenario.nominal_return_pct - scenario.mer_pct) / 100 / 12;
  const monthlyRateNoFees = scenario.nominal_return_pct / 100 / 12;
  const isLimited = LIMITED_TYPES.includes(scenario.account_type) && scenario.enforce_room_limits !== false;

  let sheltered = scenario.initial_pv; // inside the chosen account
  let overflow = 0;                    // outside it, because there was no room
  let noFees = scenario.initial_pv;    // the same plan with a 0% MER
  let contributed = scenario.initial_pv;
  let unusedRoom = scenario.carryforward_room;
  let fhsaUsed = scenario.initial_pv;  // only used for the FHSA lifetime cap
  let overflowTotal = 0;
  let overflowStartYear = null;
  const yearly = [];

  for (let yearNumber = 1; yearNumber <= scenario.years; yearNumber++) {
    const year = scenario.start_year + yearNumber - 1;

    // How much can go into the account this year?
    let room = Infinity;
    if (isLimited) {
      const rule = findTaxRule(taxRules, scenario.account_type, year);
      if (scenario.account_type === "FHSA") {
        unusedRoom = Math.min(unusedRoom, FHSA_MAX_CARRYFORWARD);
        const lifetimeCap = rule.cumulative_or_lifetime_cap ?? Infinity;
        room = Math.max(0, Math.min(rule.annual_limit + unusedRoom, lifetimeCap - fhsaUsed));
      } else {
        room = rule.annual_limit + unusedRoom;
      }
    }
    const availableRoom = room;
    let shelteredContribution = 0;
    let overflowContribution = 0;

    for (let month = 1; month <= 12; month++) {
      // First the balances grow...
      sheltered *= 1 + monthlyRate;
      overflow *= 1 + monthlyRate;
      noFees *= 1 + monthlyRateNoFees;

      // ...then the payment is added, using the room first
      const outside = toCents(Math.max(0, payment - room));
      const inside = payment - outside;
      sheltered += inside;
      overflow += outside;
      noFees += payment;
      room -= inside;
      shelteredContribution += inside;
      overflowContribution += outside;
    }

    contributed += payment * 12;
    fhsaUsed += shelteredContribution;
    unusedRoom = Math.max(0, room);
    if (overflowContribution > 0) {
      overflowTotal += overflowContribution;
      overflowStartYear = overflowStartYear ?? year;
    }

    const shelteredNominalFV = toCents(sheltered);
    const overflowNominalFV = toCents(overflow);
    const totalNominalFV = toCents(shelteredNominalFV + overflowNominalFV);
    yearly.push({
      year,
      totalContributed: toCents(contributed),
      availableRoom: isLimited ? toCents(availableRoom) : null, // null means no limit
      shelteredContribution: toCents(shelteredContribution),
      overflowContribution: toCents(overflowContribution),
      shelteredNominalFV,
      overflowNominalFV,
      totalNominalFV,
      totalRealFV: toCents(totalNominalFV / Math.pow(1 + scenario.inflation_pct / 100, yearNumber)),
      cumulativeMerDrag: toCents(noFees - totalNominalFV)
    });
  }

  return { yearly, overflowTotal: toCents(overflowTotal), overflowStartYear };
}

// How much you would need today to reach an amount later, with no other payments.
function presentValue(futureAmount, annualRatePct, years) {
  return toCents(futureAmount / Math.pow(1 + annualRatePct / 100 / 12, years * 12));
}

// Lets Node load this file for tests. Browsers skip this line.
if (typeof module !== "undefined") {
  module.exports = { runSimulation, presentValue, checkScenario, findTaxRule, ACCOUNT_TYPES, LIMITED_TYPES };
}
