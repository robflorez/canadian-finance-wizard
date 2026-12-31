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

// ---------- Income tax and take-home pay (see specs/007/spec.md) ----------
//
// An estimate for one employee with only the basic credits. Update once a year.
// Sources: CRA guide T4127, January 2027 (canada.ca), compared with taxtips.ca.
// Quebec's own brackets come from taxtips.ca, which had not confirmed them yet.
// Each bracket is [income where it starts, rate].

const INCOME_TAX_CHECKED = "2026-12-30";
const INCOME_TAX = {
  year: 2027,
  federal: {
    brackets: [[0, 0.14], [60044, 0.205], [120088, 0.26], [186157, 0.29], [265203, 0.33]],
    basic: 16879,        // basic personal amount
    basicHighIncome: 15214,
    employment: 1540,    // Canada employment amount
    quebecReduction: 0.165
  },
  pension: { exempt: 3500, ceiling: 76700, ceiling2: 87400, extraRate: 0.01, rate2: 0.04, baseRate: 0.0475, quebecBaseRate: 0.053 },
  insurance: { ceiling: 70800, rate: 0.0164, quebecRate: 0.0129 },
  quebecParental: { ceiling: 106000, rate: 0.0043 },
  provinces: {
    AB: { name: "Alberta", basic: 23225, brackets: [[0, 0.08], [62424, 0.1], [157344, 0.12], [188813, 0.13], [251750, 0.14], [377625, 0.15]] },
    BC: { name: "British Columbia", basic: 13216, brackets: [[0, 0.056], [50363, 0.077], [100728, 0.105], [115648, 0.1229], [140430, 0.147], [190405, 0.168], [265545, 0.205]] },
    MB: { name: "Manitoba", basic: 15780, brackets: [[0, 0.108], [47000, 0.1275], [100000, 0.174]] },
    NB: { name: "New Brunswick", basic: 14019, brackets: [[0, 0.094], [53693, 0.14], [107388, 0.16], [198902, 0.195]] },
    NL: { name: "Newfoundland and Labrador", basic: 15495, brackets: [[0, 0.087], [46152, 0.145], [92303, 0.158], [164792, 0.178], [230710, 0.198], [294734, 0.208], [589469, 0.213], [1178938, 0.218]] },
    NS: { name: "Nova Scotia", basic: 12350, brackets: [[0, 0.0879], [32080, 0.1495], [64160, 0.1667], [100827, 0.175], [162624, 0.21]] },
    NT: { name: "Northwest Territories", basic: 18672, brackets: [[0, 0.059], [54381, 0.086], [108765, 0.122], [176827, 0.1405]] },
    NU: { name: "Nunavut", basic: 20170, brackets: [[0, 0.04], [57252, 0.07], [114503, 0.09], [186156, 0.115]] },
    ON: { name: "Ontario", basic: 13261, brackets: [[0, 0.0505], [55023, 0.0915], [110049, 0.1116], [150000, 0.1216], [220000, 0.1316]] },
    PE: { name: "Prince Edward Island", basic: 15000, brackets: [[0, 0.095], [33928, 0.1347], [65820, 0.166], [106890, 0.1762], [142520, 0.19], [200000, 0.2]] },
    QC: { name: "Quebec", basic: 19549, brackets: [[0, 0.14], [56055, 0.19], [112105, 0.24], [136410, 0.2575]] },
    SK: { name: "Saskatchewan", basic: 21411, brackets: [[0, 0.105], [55950, 0.125], [159856, 0.145]] },
    YT: { name: "Yukon", basic: 16879, brackets: [[0, 0.064], [60044, 0.09], [120088, 0.109], [186157, 0.128], [500000, 0.15]] }
  }
};

// Tax from a list of brackets, before credits
function taxFromBrackets(income, brackets) {
  return brackets.reduce((total, [start, rate], index) => {
    const end = index + 1 < brackets.length ? brackets[index + 1][0] : Infinity;
    return total + Math.max(0, Math.min(income, end) - start) * rate;
  }, 0);
}

// Ontario adds this to its tax, in steps: [income where the step starts, amount before it, rate, highest amount]
function ontarioHealthPremium(income) {
  const steps = [[200000, 750, 0.25, 900], [72000, 600, 0.25, 750], [48000, 450, 0.25, 600], [36000, 300, 0.06, 450], [20000, 0, 0.06, 300]];
  const step = steps.find(([start]) => income > start);
  return step ? Math.min(step[3], step[1] + (income - step[0]) * step[2]) : 0;
}

// Yearly federal and provincial income tax. "credits" are the pension and insurance payments that earn a credit.
function incomeTax(taxable, province, credits, employment) {
  const { federal, provinces } = INCOME_TAX;
  const place = provinces[province];

  // The federal basic amount shrinks for high incomes
  const [, , , [phaseStart], [phaseEnd]] = federal.brackets;
  const phase = Math.min(1, Math.max(0, (taxable - phaseStart) / (phaseEnd - phaseStart)));
  const federalBasic = federal.basic - (federal.basic - federal.basicHighIncome) * phase;
  const employmentAmount = Math.min(employment, federal.employment);
  let federalTax = Math.max(0, taxFromBrackets(taxable, federal.brackets) -
    federal.brackets[0][1] * (federalBasic + credits + employmentAmount));
  if (province === "QC") federalTax *= 1 - federal.quebecReduction;

  let provincialBasic = place.basic;
  if (province === "MB") provincialBasic *= Math.min(1, Math.max(0, (400000 - taxable) / 200000));
  if (province === "YT") provincialBasic = federalBasic + employmentAmount;
  if (province !== "QC") provincialBasic += credits;
  let provincialTax = Math.max(0, taxFromBrackets(taxable, place.brackets) - place.brackets[0][1] * provincialBasic);
  if (province === "ON") provincialTax += 0.2 * Math.max(0, provincialTax - 5940) + 0.36 * Math.max(0, provincialTax - 7603);

  return federalTax + provincialTax;
}

// Estimate yearly take-home pay. "deductible" is money that goes from pay to an RRSP or pension.
function estimateTakeHome(gross, province, deductible = 0) {
  const { pension, insurance, quebecParental } = INCOME_TAX;
  const inQuebec = province === "QC";
  const pensionable = Math.max(0, Math.min(gross, pension.ceiling) - pension.exempt);
  const basePension = pensionable * (inQuebec ? pension.quebecBaseRate : pension.baseRate);
  const extraPension = pensionable * pension.extraRate +
    Math.max(0, Math.min(gross, pension.ceiling2) - pension.ceiling) * pension.rate2;
  const insured = Math.min(gross, insurance.ceiling) * (inQuebec ? insurance.quebecRate : insurance.rate) +
    (inQuebec ? Math.min(gross, quebecParental.ceiling) * quebecParental.rate : 0);

  const taxable = Math.max(0, gross - extraPension - deductible);
  const credits = basePension + insured;
  const tax = incomeTax(taxable, province, credits, gross);
  const marginalRate = taxable < 100 ? 0 : (tax - incomeTax(taxable - 100, province, credits, gross)) / 100;
  const premium = province === "ON" ? ontarioHealthPremium(taxable) : 0;
  return {
    net: toCents(gross - tax - premium - basePension - extraPension - insured),
    taxable: toCents(taxable),
    incomeTax: toCents(tax + premium), // federal and provincial, without CPP and EI
    marginalRatePct: Math.round(marginalRate * 10000) / 100
  };
}

// ---------- Employer match ----------

// What the employer adds in a year, what it could add, and how much you need to contribute to get it all.
// employer: { offersMatch, matchRatePct, matchUpToPct, matchCapAnnual }
function employerMatch(employer, gross, yourContribution) {
  if (!employer.offersMatch) return { received: 0, full: 0, missed: 0, needed: 0 };
  const rate = employer.matchRatePct / 100;
  // The match stops at a share of salary, at a dollar cap, or at whichever comes first
  const bySalary = employer.matchUpToPct === null ? Infinity : gross * employer.matchUpToPct / 100;
  const byCap = employer.matchCapAnnual === null ? Infinity : employer.matchCapAnnual / rate;
  const needed = Math.min(bySalary, byCap);
  const full = toCents(needed * rate);
  const received = toCents(Math.min(yourContribution, needed) * rate);
  return { received, full, missed: toCents(full - received), needed: toCents(needed) };
}

// ---------- 36-month cash flow ----------

// "2027-01" plus 12 gives "2028-01"
function addMonths(monthText, count) {
  const [year, month] = monthText.split("-").map(Number);
  const total = year * 12 + month - 1 + count;
  return `${Math.floor(total / 12)}-${String(total % 12 + 1).padStart(2, "0")}`;
}

// One month of a debt: interest is added first, then the payment is taken off
function payDebt(balance, apr, payment) {
  const interest = toCents(balance * apr / 100 / 12);
  const paid = toCents(Math.min(balance + interest, payment));
  return { interest, paid, balance: toCents(balance + interest - paid) };
}

// When is a debt gone, and how much interest does it cost? Stops after 50 years.
function debtPayoff(debt, extra = 0) {
  let balance = debt.balance;
  let interest36 = 0;
  for (let month = 1; month <= 600; month++) {
    const result = payDebt(balance, debt.apr, debt.minPayment + extra);
    balance = result.balance;
    if (month <= 36) interest36 += result.interest;
    if (balance <= 0) return { months: month, interest36: toCents(interest36) };
  }
  return { months: null, interest36: toCents(interest36) }; // null means never at this payment
}

// Your yearly contribution to the employer's plan
function planContribution(employer, gross) {
  if (!employer.offersMatch) return 0;
  return employer.contributionUnit === "percent" ? gross * employer.contributionValue / 100 : employer.contributionValue * 12;
}

// The way to a goal, one year at a time, with raises and new pay (see specs/014/spec.md).
// plan: { opening, grossAnnual, raisePct, employer, planned (a month), returnPct, inflationPct,
//         years, startYear, firstMonths, risesWithPay, steps: [{ year, grossAnnual, employerAnnual }],
//         pots: [{ balance, monthly, ratePct, isTaxed }] }
// "opening" and "planned" are invested and not taxed later. Each pot is other money with its own
// rate (null means invested too). "isTaxed" money, such as an RRSP, is taxed when it comes out.
// Money that goes in at work is invested, and taxed later.
// Results are for calendar years. "firstMonths" is how many months of the first year are left
// (12 if not given), so the last year can also be a part of a year.
// Returns [{ year, months, pay, saved, balance, real, taxedReal }]. "real" is in today's dollars,
// and "taxedReal" is the part of it that is taxed later.
function goalPath(plan) {
  const results = [];
  const pots = [
    { balance: plan.opening, monthly: plan.planned, ratePct: null, isTaxed: false },
    ...(plan.pots ?? [])
  ].map((pot) => ({ ...pot, balance: Math.max(0, pot.balance), growth: (pot.ratePct ?? plan.returnPct) / 100 / 12 }));
  const work = { balance: 0, monthly: 0, growth: plan.returnPct / 100 / 12, isTaxed: true };
  const planned = pots.reduce((total, pot) => total + pot.monthly, 0);
  let pay = plan.grossAnnual;  // null when only the take-home pay is known
  let rise = 1;                // how much pay went up since today: 1.5 is 50% more
  let employerAnnual = null;   // a typed amount replaces the match

  const total = plan.years * 12;
  let elapsed = 0; // months
  for (let index = 0; elapsed < total; index++) {
    const year = plan.startYear + index;
    const months = Math.min(total - elapsed, index === 0 ? plan.firstMonths ?? 12 : 12);
    const step = plan.steps.find((item) => item.year === year);
    if (index > 0 || step) { // raises come every January
      const riseBefore = rise;
      if (index > 0) rise *= 1 + plan.raisePct / 100;
      if (step && step.grossAnnual !== null && plan.grossAnnual) rise = step.grossAnnual / plan.grossAnnual;
      if (employerAnnual !== null && riseBefore > 0) employerAnnual *= rise / riseBefore;
      if (step && step.employerAnnual !== null) employerAnnual = step.employerAnnual;
      pay = plan.grossAnnual === null ? null : plan.grossAnnual * rise;
    }

    const depositRise = plan.risesWithPay ? rise : 1;
    // A percentage already follows pay. An amount in dollars rises only if the person says so.
    const isPercent = plan.employer.contributionUnit === "percent";
    const yours = planContribution(plan.employer, pay ?? 0) * (isPercent ? 1 : depositRise);
    const match = employerAnnual ?? employerMatch(plan.employer, pay ?? 0, yours).received;
    const saved = planned * 12 * depositRise + yours + match;

    for (let month = 0; month < months; month++) {
      pots.forEach((pot) => { pot.balance = pot.balance * (1 + pot.growth) + pot.monthly * depositRise; });
      work.balance = work.balance * (1 + work.growth) + (yours + match) / 12;
    }
    elapsed += months;
    const sum = (list) => list.reduce((all, pot) => all + pot.balance, 0);
    const balance = sum([...pots, work]);
    const prices = Math.pow(1 + plan.inflationPct / 100, elapsed / 12);
    results.push({
      year,
      months,
      pay: pay === null ? null : toCents(pay),
      saved: toCents(saved * months / 12),
      balance: toCents(balance),
      real: toCents(balance / prices),
      taxedReal: toCents(sum([...pots, work].filter((pot) => pot.isTaxed)) / prices)
    });
  }
  return results;
}

// A rough tax on money taken out of an RRSP, spread evenly over the years of retirement.
// The basic credits are left out, because CPP and OAS usually use them.
const RETIREMENT_YEARS = 25;
function retirementTax(amount, province) {
  const { federal, provinces } = INCOME_TAX;
  const yearly = Math.max(0, amount) / RETIREMENT_YEARS;
  const federalTax = taxFromBrackets(yearly, federal.brackets) * (province === "QC" ? 1 - federal.quebecReduction : 1);
  return toCents((federalTax + taxFromBrackets(yearly, provinces[province].brackets)) * RETIREMENT_YEARS);
}

// Monthly income after 65, before tax and in today's dollars.
//   balance: savings at retirement, spread over RETIREMENT_YEARS without more growth
//   taxed:   the part of the savings that is taxed when it comes out
//   cpp:     CPP or QPP a month.  canadaYears: years in Canada from 18 to 65
//   oas:     { monthly, reducedFrom, reducedPct }: the full amount, and the yearly income where it goes down
function retirementIncome({ balance, taxed, cpp, canadaYears, oas }) {
  const months = RETIREMENT_YEARS * 12;
  // 40 years give the full OAS. Fewer than 10 give none.
  const full = canadaYears < 10 ? 0 : oas.monthly * Math.min(canadaYears, 40) / 40;
  const yearly = (taxed / months + cpp + full) * 12;
  const cut = Math.max(0, yearly - oas.reducedFrom) * oas.reducedPct / 100 / 12;
  const oasPaid = Math.max(0, full - cut);
  const savings = Math.max(0, balance) / months;
  return { savings: toCents(savings), cpp: toCents(cpp), oas: toCents(oasPaid), total: toCents(savings + cpp + oasPaid) };
}

// Project 36 months. Every month uses the yearly average, so a month with three paydays is not shown apart.
// plan: { startMonth, income, expenses, employer, planned, debts, inflationPct, returnPct, startingCash }
// Optional: deductible, the part of "planned" that goes to an RRSP or FHSA each month. With it, each April
// has the tax refund for the months of the year before that are in this projection.
function projectCashFlow(plan) {
  const { income, employer } = plan;
  const growth = plan.returnPct / 100 / 12;
  const debts = plan.debts.map((debt) => ({ ...debt }));
  const startingDebt = debts.reduce((total, debt) => total + debt.balance, 0);
  let cash = plan.startingCash;
  let savings = 0;
  let refundDue = 0;  // for the calendar year that just ended
  let refundNext = 0; // for the calendar year that is running
  const months = [];

  for (let index = 0; index < 36; index++) {
    const year = Math.floor(index / 12);
    const month = addMonths(plan.startMonth, index);

    // Raises and inflation arrive once a year
    const raise = Math.pow(1 + income.raisePct / 100, year);
    const gross = (income.grossAnnual ?? 0) * raise;
    const yours = planContribution(employer, gross);
    const match = employerMatch(employer, gross, yours).received;
    const usesNet = income.netMonthly !== null;
    const pay = usesNet ? income.netMonthly * raise : estimateTakeHome(gross, income.province, yours).net / 12;
    // Typed take-home pay may already have the plan contribution taken off
    const yoursFromPay = usesNet && employer.alreadyDeducted ? 0 : yours / 12;
    const bonus = Number(month.slice(5)) === income.bonusMonth ? income.bonusNet : 0;
    const expenses = plan.expenses * Math.pow(1 + plan.inflationPct / 100, year);

    let debtPayments = 0;
    let interest = 0;
    debts.forEach((debt) => {
      if (debt.balance <= 0) return;
      const result = payDebt(debt.balance, debt.apr, debt.minPayment);
      debt.balance = result.balance;
      debtPayments += result.paid;
      interest += result.interest;
    });

    const contributions = plan.planned + yoursFromPay;

    if (month.endsWith("-01")) {
      refundDue = refundNext;
      refundNext = 0;
    }
    let refund = 0;
    if (plan.deductible > 0 && gross > 0) {
      const taxFor = (extra) => estimateTakeHome(gross, income.province, yours + extra).net;
      refundNext += (taxFor(plan.deductible * 12) - taxFor(0)) / 12;
      if (month.endsWith("-04")) {
        refund = refundDue;
        refundDue = 0;
      }
    }

    const inflow = toCents(pay + bonus + refund);
    const outflow = toCents(expenses + debtPayments + contributions);
    const net = toCents(inflow - outflow);
    cash += net;
    savings = savings * (1 + growth) + plan.planned + yours / 12 + match / 12;
    const debtLeft = toCents(debts.reduce((total, debt) => total + debt.balance, 0));

    months.push({
      month, inflow, outflow, net,
      bonus: toCents(bonus),
      refund: toCents(refund),
      expenses: toCents(expenses),
      debtPayments: toCents(debtPayments),
      contributions: toCents(contributions),
      employerMatch: toCents(match / 12),
      interest: toCents(interest),
      cash: toCents(cash),
      debtLeft,
      debtPaid: toCents(startingDebt - debtLeft),
      savingsAdded: toCents(savings)
    });
  }
  return months;
}

// Add months together: 3 for quarters, 12 for years. Balances use the last month of the group.
function groupMonths(months, size) {
  const groups = [];
  for (let start = 0; start < months.length; start += size) {
    const part = months.slice(start, start + size);
    const group = { ...part[part.length - 1], month: part[0].month, lastMonth: part[part.length - 1].month };
    ["inflow", "outflow", "net", "bonus", "refund", "expenses", "debtPayments", "contributions", "employerMatch", "interest"].forEach((name) => {
      group[name] = toCents(part.reduce((total, item) => total + item[name], 0));
    });
    group.deficits = part.filter((item) => item.net < 0).length;
    groups.push(group);
  }
  return groups;
}

// ---------- Balance heatmap (specs/011) ----------

// The lowest balance of colour levels 1 to 5. Anything lower is level 0.
const HEATMAP_LIMITS = [0.01, 1000, 5000, 15000, 50000];

function balanceLevel(balance) {
  return HEATMAP_LIMITS.filter((limit) => balance >= limit).length;
}

// One product's balance at the end of each month of a year, as a list of 12.
//   list:  the product's entries, oldest first
//   today: "YYYY-MM-DD". Later entries are left out.
// Each month is { balance, count, lastDate }, where "count" is the number of entries that month.
// It is null before the first entry and after the current month.
function monthBalances(list, year, today) {
  const months = [];
  let balance = 0;
  let lastDate = null;
  let next = 0; // the next entry to read

  for (let month = 1; month <= 12; month++) {
    const name = `${year}-${String(month).padStart(2, "0")}`; // such as "2026-08"
    let count = 0;
    // Dates written this way can be compared as text
    while (next < list.length && list[next].date <= today && list[next].date.slice(0, 7) <= name) {
      const entry = list[next];
      // Same rule as summariseProduct in app.js
      balance = (entry.previousBalance ?? balance) + entry.amount;
      lastDate = entry.date;
      if (entry.date.slice(0, 7) === name) count++;
      next++;
    }
    const isBlank = lastDate === null || name > today.slice(0, 7);
    // Adding 0 turns -0 into 0
    months.push(isBlank ? null : { balance: toCents(balance) + 0, count, lastDate });
  }
  return months;
}

// ---------- Consultation (see specs/012/spec.md) ----------

// One year of a cash balance: the interest, what inflation takes, and the difference
function cashErosion(balance, ratePct, inflationPct) {
  const earned = toCents(balance * ratePct / 100);
  const lost = toCents(balance * inflationPct / 100);
  return { earned, lost, real: toCents(earned - lost) };
}

// How much more a better rate pays after some years, with interest added once a year
function extraFromRate(amount, ratePct, betterRatePct, years) {
  return toCents(amount * (Math.pow(1 + betterRatePct / 100, years) - Math.pow(1 + ratePct / 100, years)));
}

// What a lower fee keeps in the account after some years. Growth is left out, because nobody knows it.
function feeSaving(amount, merPct, lowerMerPct, years) {
  return toCents(amount * (Math.pow(1 - lowerMerPct / 100, years) - Math.pow(1 - merPct / 100, years)));
}

// Interest in the first year when the same amount is added every month
function firstYearInterest(monthly, ratePct) {
  // Each deposit stays 6.5 months on average, from 12 months for the first to 1 for the last
  return toCents(monthly * 12 * ratePct / 100 * 6.5 / 12);
}

// ---------- Growth of an account ----------

// How much an account grew, without counting deposits as growth ("modified Dietz" method).
//   start:    what it was worth on the first day
//   end:      what it was worth on the last day, before that day's deposit
//   deposits: [{ amount, share }]. "share" is the part of the period the money was there:
//             1 is all of it, 0.5 is half. Withdrawals are negative.
// A deposit made on the last day had no time to grow, so it does not lower the result.
function timedGrowth(start, end, deposits) {
  const added = deposits.reduce((total, item) => total + item.amount, 0);
  const invested = start + deposits.reduce((total, item) => total + item.amount * item.share, 0);
  const gain = end - start - added;
  return { gain, invested, growth: invested > 0 ? gain / invested * 100 : null };
}

// ---------- Yearly target (see specs/013/spec.md) ----------

// What an account had at the end of a year (or today), or null before its first entry
function yearBalance(list, year, today) {
  const months = monthBalances(list, year, today).filter((month) => month !== null);
  return months.length > 0 ? months[months.length - 1].balance : null;
}

// The balance when a year started. In an account's first year, "first" says whether
// its first amount was there already (first year counted) or is new money (later years).
function openingBalance(lists, year, today, isFirstYear) {
  return toCents(lists.reduce((total, list) => {
    const before = yearBalance(list, year - 1, today);
    if (before !== null) return total + before;
    const first = list[0];
    if (first.date > today || Number(first.date.slice(0, 4)) !== year) return total;
    return total + (first.previousBalance ?? 0) + (isFirstYear ? first.amount : 0);
  }, 0));
}

// One result for each year, from the first year counted to the current one.
//   lists:  the entries of each account that counts, oldest first
//   target: { startYear, startBalance, yearlyAmount, growthPct }
//   today:  "YYYY-MM-DD"
// "reachedPct" compares the real rise of the balance with the planned one. It can be negative.
function yearlyResults(lists, target, today) {
  const results = [];
  const currentYear = Number(today.slice(0, 4));
  for (let year = target.startYear; year <= currentYear; year++) {
    const isFirstYear = year === target.startYear;
    const opening = isFirstYear && target.startBalance !== null
      ? target.startBalance : openingBalance(lists, year, today, isFirstYear);
    const final = toCents(lists.reduce((total, list) => total + (yearBalance(list, year, today) ?? 0), 0));
    const growth = Math.max(0, opening) * target.growthPct / 100;
    const goal = toCents(opening + growth + target.yearlyAmount);
    // Rounded down, so 100 is only shown when the target is really reached.
    // The tiny amount corrects sums such as 0.1 + 0.2.
    const reachedPct = Math.floor((final - opening) / (goal - opening) * 100 + 1e-9);
    results.push({ year, opening, goal, final, change: toCents(final - opening), reachedPct, isCurrent: year === currentYear });
  }
  return results;
}

// What a balance grows to when the same amount is added at the end of each year
function balanceAfterYears(opening, yearlyAmount, growthPct, years) {
  let balance = opening;
  for (let year = 0; year < years; year++) balance += Math.max(0, balance) * growthPct / 100 + yearlyAmount;
  return toCents(balance);
}

// The amount to add each year to reach a goal. 0 if growth alone reaches it.
function neededEachYear(opening, goal, growthPct, years) {
  const start = opening * (opening > 0 ? Math.pow(1 + growthPct / 100, years) : 1);
  const factor = growthPct === 0 ? years : (Math.pow(1 + growthPct / 100, years) - 1) / (growthPct / 100);
  return Math.max(0, toCents((goal - start) / factor));
}

// Lets Node load this file for tests. Browsers skip this line.
if (typeof module !== "undefined") {
  module.exports = {
    runSimulation, presentValue, checkScenario, findTaxRule, ACCOUNT_TYPES, LIMITED_TYPES,
    INCOME_TAX, estimateTakeHome, employerMatch, debtPayoff, projectCashFlow, groupMonths, addMonths,
    HEATMAP_LIMITS, balanceLevel, monthBalances,
    cashErosion, extraFromRate, feeSaving, firstYearInterest,
    yearlyResults, balanceAfterYears, neededEachYear, goalPath,
    timedGrowth, retirementTax, retirementIncome
  };
}
