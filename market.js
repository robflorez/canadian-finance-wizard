// Canadian market data used by the consultation (see specs/012/spec.md).
// Only data: no code, no requests. The app never changes these figures by itself.
//
// To update: open each source, change the figure and its "asOf" date, then change
// "lastUpdated" and raise "version". Leave out anything you cannot confirm.
//   isOfficial - true when the figure was read on the institution's own page

const MARKET = {
  version: 3,
  lastUpdated: "2026-12-31",

  benchmarks: {
    policyRate: { ratePct: 2.75, asOf: "2026-12-09", next: "2027-01-27", name: "Bank of Canada policy rate", isOfficial: true,
      source: "https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/" },
    inflation: { ratePct: 2.4, asOf: "2026-12-14", period: "November 2026", name: "Consumer Price Index, 12-month change", isOfficial: true,
      source: "https://www150.statcan.gc.ca/n1/daily-quotidien/261214/dq261214a-eng.htm" }
  },

  // Public pensions at 65, a month. "average" is for new CPP pensions; the QPP is about the same.
  // OAS changes every three months. It goes down by "reducedPct" % of yearly income above "reducedFrom".
  pensions: {
    cpp: { average: 871.84, maximum: 1578.42, asOf: "2027-01-01", isOfficial: true, name: "CPP at 65",
      source: "https://www.canada.ca/en/services/benefits/publicpensions/cpp/payment-amounts.html" },
    oas: { monthly: 765.55, reducedFrom: 97801, reducedPct: 15, asOf: "2027-01-01", isOfficial: true, name: "OAS from 65 to 74, January to March 2027",
      source: "https://www.canada.ca/en/employment-social-development/programs/pensions/pension/statistics/2027-quarterly-january-march.html" }
  },

  // Regular rates, without promotions. "condition" is what you must do to get the rate.
  // "accounts" are the types of account that get it.
  savings: [
    { institution: "Oaken Financial", product: "Savings Account", ratePct: 3, accounts: ["Savings", "TFSA", "RRSP"], asOf: "2026-12-30", isOfficial: true,
      source: "https://www.oaken.com/gic-rates/" },
    { institution: "EQ Bank", product: "Personal Account", ratePct: 3, accounts: ["Savings"], condition: "needs direct deposit", asOf: "2026-12-31", isOfficial: true,
      source: "https://www.eqbank.ca/personal-banking/personal-account" },
    { institution: "EQ Bank", product: "TFSA savings", ratePct: 2, accounts: ["TFSA"], asOf: "2026-12-31", isOfficial: true,
      source: "https://www.eqbank.ca/personal-banking/tfsa" },
    { institution: "Wealthsimple", product: "Savings", ratePct: 2.5, accounts: ["Savings"], asOf: "2026-12-11", isOfficial: false,
      source: "https://www.moneysense.ca/news/wealthsimple-canada-changes-milestone-rewards-cash-back/" },
    { institution: "Scotiabank", product: "High Interest Savings, $10,000 to $99,999", ratePct: 2, accounts: ["Savings"], condition: "pays 0% below $10,000", asOf: "2026-12-16", isOfficial: true,
      source: "https://www.scotiabank.com/ca/en/personal/rates-prices/savings-account-rates.html" },
    { institution: "RBC", product: "High Interest eSavings", ratePct: 0.65, accounts: ["Savings"], asOf: "2026-12-31", isOfficial: true,
      source: "https://www.rbcroyalbank.com/rates/persacct.html" },
    { institution: "TD", product: "ePremium Savings, from $10,000", ratePct: 0.55, accounts: ["Savings"], condition: "pays 0% below $10,000", asOf: "2026-12-31", isOfficial: true,
      source: "https://www.td.com/ca/en/personal-banking/products/bank-accounts/account-rates" },
    { institution: "Scotiabank", product: "Momentum PLUS, regular rate", ratePct: 0.4, accounts: ["Savings"], asOf: "2026-12-31", isOfficial: true,
      source: "https://www.scotiabank.com/ca/en/personal/rates-prices/savings-account-rates.html" }
  ],

  // Offers that end. They are shown only as notes, never used in the plan.
  promos: [
    { institution: "RBC", text: "5.10% for the first 3 months", asOf: "2026-12-30", source: "https://www.ratehub.ca/savings-accounts/accounts/high-interest" },
    { institution: "CIBC", text: "5.10% for the first 3 months", asOf: "2026-12-30", source: "https://www.ratehub.ca/savings-accounts/accounts/high-interest" },
    { institution: "Simplii Financial", text: "5.00% for the first 5 months", asOf: "2026-12-30", source: "https://www.ratehub.ca/savings-accounts/accounts/high-interest" },
    { institution: "Scotiabank", text: "up to 5.00% for the first 3 months", asOf: "2026-12-30", source: "https://www.ratehub.ca/savings-accounts/accounts/high-interest" },
    { institution: "Tangerine", text: "4.50% for the first 5 months", asOf: "2026-12-30", source: "https://www.ratehub.ca/savings-accounts/accounts/high-interest" }
  ],

  // The usual savings rate at each bank, used only when a person has not typed theirs.
  // BMO, CIBC, Tangerine and Simplii: published sources say 0.30% to 0.40%.
  typicalRates: {
    "scotia": 0.4, "rbc": 0.65, "royal bank": 0.65, "td": 0.55, "bmo": 0.4, "cibc": 0.4, "tangerine": 0.4,
    "simplii": 0.4, "wealthsimple": 2.5, "eq bank": 3, "oaken": 3
  },
  otherTypicalRate: 0.4,
  typicalGicRate: 3, // 1-year special rate at RBC and TD, used when a GIC's rate is not typed

  // Non-redeemable GICs: the rate for each number of years
  gics: [
    { institution: "WealthONE (from $1,000)", rates: { 1: 4.15, 2: 4.3, 3: 4.4, 5: 4.55 }, accounts: ["Non-registered", "TFSA", "RRSP"], asOf: "2026-12-18", isOfficial: true,
      source: "https://www.wealthonebankofcanada.com/Invest/GICs" },
    { institution: "Oaken Financial", rates: { 1: 3.85, 2: 4.15, 3: 4.2, 5: 4.3 }, accounts: ["Non-registered", "TFSA", "RRSP"], asOf: "2026-12-30", isOfficial: true,
      source: "https://www.oaken.com/gic-rates/" },
    { institution: "EQ Bank", rates: { 1: 3.75, 2: 4, 3: 3.85, 5: 4.05 }, accounts: ["Non-registered", "TFSA", "RRSP", "FHSA"], asOf: "2026-12-31", isOfficial: true,
      source: "https://www.eqbank.ca/personal-banking/gics" },
    { institution: "RBC and TD, special rates", rates: { 1: 3, 2: 3.2, 5: 3.55 }, accounts: ["Non-registered", "TFSA", "RRSP"], asOf: "2026-12-13", isOfficial: false,
      source: "https://www.growsimple.ca/best-gic-rates-canada/" }
  ],

  // Online trades. "isFree" means $0 for every stock and ETF trade.
  brokerages: [
    { institution: "National Bank Direct Brokerage", isFree: true, text: "$0 for stocks and ETFs. A $100 yearly fee can apply below $20,000.", asOf: "2026-12-31", isOfficial: true,
      source: "https://nbdb.ca/pricing.html" },
    { institution: "Wealthsimple", isFree: true, text: "$0 for stocks and ETFs. Offers fractional shares.", asOf: "2026-12-31", isOfficial: false,
      source: "https://www.growsimple.ca/best-gic-rates-canada/" },
    { institution: "Questrade", isFree: true, text: "$0 for stocks and ETFs. Offers fractional shares.", asOf: "2026-12-31", isOfficial: false,
      source: "https://www.questrade.com/learning/top-trading-apps-canada-2026" },
    { institution: "TD Direct Investing", isFree: false, text: "$9.99 a trade, partial shares $1.99, some ETFs $0.", asOf: "2026-12-31", isOfficial: true,
      source: "https://www.td.com/ca/en/investing/direct-investing/pricing" },
    { institution: "RBC Direct Investing", isFree: false, text: "$0 in GoSmart accounts for new investors (TFSA, FHSA, RRSP). Otherwise $9.95 a trade, some ETFs $0.", asOf: "2026-12-31", isOfficial: true,
      source: "https://www.rbcdirectinvesting.com/pricing/" }
  ],

  // merPct is the yearly cost. "stocksPct" is the target share of stocks; 0 means a cash fund.
  // Yields are not comparable with each other, so "yieldText" says what each one is.
  etfs: [
    { ticker: "XEQT", stocksPct: 100, merPct: 0.19, yieldText: "1.61% paid over the last 12 months", asOf: "2026-12-29", isOfficial: true, source: "https://www.blackrock.com/ca/investors/en/products/309480/ishares-core-equity-etf-portfolio" },
    { ticker: "VEQT", stocksPct: 100, merPct: 0.19, yieldText: "1.26% paid over the last 12 months", asOf: "2026-11-30", isOfficial: true, source: "https://www.vanguard.ca/en/product/etf/asset-allocation/9692/vanguard-allequity-etf-portfolio" },
    { ticker: "XGRO", stocksPct: 80, merPct: 0.19, yieldText: "1.36% current distribution yield", asOf: "2026-12-29", isOfficial: true, source: "https://www.blackrock.com/ca/investors/en/products/239447/ishares-core-growth-etf-portfolio" },
    { ticker: "VGRO", stocksPct: 80, merPct: 0.19, yieldText: "1.80% paid over the last 12 months", asOf: "2026-11-30", isOfficial: true, source: "https://www.vanguard.ca/en/product/etf/asset-allocation/9579/vanguard-growth-etf-portfolio" },
    { ticker: "XBAL", stocksPct: 60, merPct: 0.18, yieldText: "1.82% current distribution yield", asOf: "2026-12-29", isOfficial: true, source: "https://www.blackrock.com/ca/investors/en/products/239449/ishares-core-balanced-etf-portfolio" },
    { ticker: "VBAL", stocksPct: 60, merPct: 0.19, yieldText: "2.17% paid over the last 12 months", asOf: "2026-11-30", isOfficial: true, source: "https://www.vanguard.ca/en/product/etf/asset-allocation/9578/vanguard-balanced-etf-portfolio" },
    { ticker: "XCNS", stocksPct: 40, merPct: 0.18, yieldText: "2.35% current distribution yield", asOf: "2026-12-29", isOfficial: true, source: "https://www.blackrock.com/ca/investors/en/products/309484/ishares-core-conservative-balanced-etf-portfolio" },
    { ticker: "VCNS", stocksPct: 40, merPct: 0.19, yieldText: "2.56% paid over the last 12 months", asOf: "2026-11-30", isOfficial: true, source: "https://www.vanguard.ca/en/product/etf/asset-allocation/9577/vanguard-conservative-etf-portfolio" },
    { ticker: "PSA", stocksPct: 0, merPct: 0.17, yieldText: "2.70% now, after fees", asOf: "2026-12-30", isOfficial: true, source: "https://www.purposeinvest.com/funds/purpose-high-interest-savings-fund" },
    { ticker: "CBIL", stocksPct: 0, merPct: 0.11, yieldText: "2.19% paid over the last 12 months", asOf: "2026-12-30", isOfficial: false, source: "https://wowa.ca/etf/cbil" },
    { ticker: "CASH", stocksPct: 0, merPct: 0.11, yieldText: "2.02% paid over the last 12 months", asOf: "2026-12-30", isOfficial: false, source: "https://wowa.ca/etf/cash" }
  ]
};

// Lets Node load this file for tests. Browsers skip this line.
if (typeof module !== "undefined") module.exports = { MARKET };
