import fs from "node:fs";

const OUT_DIR = "outputs/current-run";
const raw = JSON.parse(fs.readFileSync(`${OUT_DIR}/raw-scrape.json`, "utf8"));
const byId = new Map(raw.fresh.map((r) => [r.id, r]));
const loggedAt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
}).format(new Date()).replace(",", "") + " PT";

function age(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const hours = Math.round(ms / 36e5);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

const selected = [
  {
    id: "2084371856736600095",
    headline: "POWL awarded data-center order exceeding $400M",
    type: "News",
    driver: "NVDA · D1 demand",
    confidence: "Confirmed · Powell IR reported a post-Q2 mega data-center order >$400M",
    price: "POWL data-center demand already reflected in order/backlog narrative; exact post-day price context unavailable",
    metric: "",
  },
  {
    id: "2084272418756219209",
    headline: "Morgan Stanley sees ~$1.2T consensus / $1.4T cloud capex in 2027",
    type: "News",
    driver: "Both · D1 demand",
    confidence: "Rumor · exact 2027 figure not independently found in tier-1 source during run",
    price: "price context unavailable",
    metric: "MSFT-CAPEX-Q",
  },
  {
    id: "2084200894288281662",
    headline: "Reuters: CXMT weighs second Beijing DRAM fab",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · Reuters relayed by Barron's/MarketWatch; CXMT scale/oversupply risk",
    price: "MU initially pressured then recovered to +0.7% Aug 3 per Barron's; reaction mixed",
    metric: "DRAM-CONTRACT",
  },
  {
    id: "2083169701551857833",
    headline: "Bloomberg: Moonshot accessed ~20k Nvidia chips via Alibaba",
    type: "News",
    driver: "NVDA · D4 China/policy",
    confidence: "Reported · Bloomberg/MarketWatch; Alibaba denied H200-powered compute but not all chip access",
    price: "NVDA/China policy context active; exact post-day price context unavailable",
    metric: "BIS-RULES",
  },
  {
    id: "2084410347726004534",
    headline: "DigiTimes: 2027 DRAM/HBM capacity already sold out",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · DigiTimes via @jukan05; not primary supplier confirmation",
    price: "memory trade volatile after SK Hynix/Samsung prints; price context mixed",
    metric: "HBM-STATUS",
  },
  {
    id: "2084199116888756522",
    headline: "Reuters: CXMT expansion could double capacity above 600k wpm",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · Reuters relayed by Barron's/MarketWatch",
    price: "MU closed +0.7% Aug 3 after early weakness; reaction mixed",
    metric: "DRAM-CONTRACT",
  },
  {
    id: "2083391030720868675",
    headline: "Rumor: Micron Taiwan labor union considering strike over bonuses",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Rumor · no independent source found during run",
    price: "price context unavailable",
    metric: "",
  },
  {
    id: "2083033961786490913",
    headline: "Apple says memory prices rose sharply and will rise further",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · MarketWatch/Tom's Hardware from Apple call commentary",
    price: "AAPL sold off after outlook; memory-cost pressure reflected in coverage",
    metric: "DRAM-CONTRACT",
  },
  {
    id: "2082648070932836768",
    headline: "Samsung plans to allocate 60-70% of memory capacity to LTAs",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · Samsung call relay; exact transcript not independently fetched",
    price: "Samsung/SK Hynix memory stocks volatile after earnings; price context mixed",
    metric: "HBM-STATUS",
  },
  {
    id: "2082642352989196780",
    headline: "Samsung: agentic AI driving explosive memory demand; shortage expected to persist",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · AP confirms Samsung record Q2 profit and AI/HBM demand context",
    price: "Korean memory equities sold off despite record results; reaction contradicted fundamentals",
    metric: "HBM-STATUS",
  },
  {
    id: "2084068638030791089",
    headline: "Nvidia Spectrum-X Ethernet Photonics/CPO in production for Vera Rubin",
    type: "News",
    driver: "NVDA · D2 supply",
    confidence: "Confirmed · Nvidia May 31 press release says Spectrum-X Ethernet Photonics now in production",
    price: "NVDA price context unavailable in run; driver evidence is supply-chain readiness",
    metric: "",
  },
  {
    id: "2084055853414621571",
    headline: "Rumor: Google TPU demand could reach 15M by 2028 and use Intel EMIB",
    type: "News",
    driver: "NVDA · D3 competition",
    confidence: "Rumor · media-report relay not independently corroborated during run",
    price: "price context unavailable",
    metric: "ACCEL-SHARE",
  },
  {
    id: "2084051323373404453",
    headline: "Media: TSMC 3nm at 180k wpm in Q4, 2nm at 100k wpm by year-end",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · media relay via @dnystedt; not TSMC primary",
    price: "price context unavailable",
    metric: "TSMC-CAPEX-Q",
  },
  {
    id: "2084375293892956366",
    headline: "onsemi: AI data-center revenue expected to more than double in 2026",
    type: "News",
    driver: "Both · D1 demand",
    confidence: "Reported · WSJ/Barron's from onsemi Q2 results",
    price: "ON +6% AH per The Transcript/Barron's; already reflected near-term",
    metric: "",
  },
  {
    id: "2084006322933289403",
    headline: "Digital Realty: $1.9B total backlog; July hyperscale leases add $410M annualized rent",
    type: "News",
    driver: "Both · D1 demand",
    confidence: "Confirmed · Digital Realty Q2 release",
    price: "DLR demand tape already visible in record backlog; exact post-day price context unavailable",
    metric: "",
  },
  {
    id: "2083856801682866477",
    headline: "Semi-cap service revenue growing faster than equipment revenue",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · @SKundojjala synthesis of ASML/Lam/TEL/KLA June-quarter reports",
    price: "price context unavailable",
    metric: "ASML-BOOK-Q",
  },
  {
    id: "2083087624894652615",
    headline: "Kioxia: NAND demand expected to exceed supply in CY27",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · TrendForce/Morningstar context supports NAND tightness into 2027",
    price: "NAND tightness broadly reflected in memory-stock volatility; exact context unavailable",
    metric: "NAND-CONTRACT",
  },
  {
    id: "2082778723204628542",
    headline: "Qualcomm custom data-center silicon ships to hyperscalers in Dec quarter",
    type: "News",
    driver: "NVDA · D3 competition",
    confidence: "Confirmed · Qualcomm data-center roadmap; DigiTimes/DCD reported Dec-quarter custom silicon shipments",
    price: "QCOM sold off after print on handset/memory-cost pressure; competitive signal not cleanly reflected",
    metric: "ACCEL-SHARE",
  },
  {
    id: "2082769859205910671",
    headline: "Arm data-center royalties more than doubled YoY",
    type: "News",
    driver: "AMD · A4 CPU franchise",
    confidence: "Confirmed · Arm shareholder materials state data-center royalties more than doubled YoY",
    price: "ARM sold off on royalty-growth concerns despite AI demand; reaction mixed",
    metric: "",
  },
  {
    id: "2082765567019373044",
    headline: "Samsung Q2: semis +326% YoY; DRAM ASP up mid-40% QoQ; HBM4 >3x QoQ in Q3",
    type: "News",
    driver: "Both · D2 supply",
    confidence: "Reported · Samsung call relay; AP confirms record Q2 profit driven by AI/HBM demand",
    price: "Korean chip equities sold off despite record results; reaction contradicted fundamentals",
    metric: "HBM-STATUS",
  },
  {
    id: "2083438823548293140",
    headline: "Lumentum InP laser supply gap >30% for AI data centers",
    type: "News",
    driver: "Discovery · Candidate ticker",
    confidence: "Reported · Lumentum/Motley Fool/S&P context supports >30% optical supply-demand gap",
    price: "LITE AI optics strength broadly reflected in S&P upgrade/AI-growth coverage; exact context unavailable",
    metric: "",
  },
  {
    id: "2083270545320386734",
    headline: "Shadow recap: four hyperscaler 2026 capex guides ~$720B-$745B",
    type: "News",
    driver: "Discovery · Both · D1 demand",
    confidence: "Confirmed · MSFT/AMZN/GOOGL/META earnings materials and current reports support raised capex",
    price: "AMZN/MSFT rallied Aug 3 while prior META/GOOGL reaction was mixed; price context mixed",
    metric: "MSFT-CAPEX-Q",
  },
  {
    id: "2082720873908494456",
    headline: "FormFactor CPO revenue expected at high end of $10M-$20M guide",
    type: "News",
    driver: "Discovery · Candidate ticker",
    confidence: "Reported · Zacks/TipRanks earnings-call summaries cite CPO guide at high end",
    price: "FORM already strong YTD in coverage; exact context unavailable",
    metric: "",
  },
  {
    id: "2082513405219631384",
    headline: "GlobalFoundries gets $300M CHIPS award for silicon photonics",
    type: "News",
    driver: "Discovery · Candidate ticker",
    confidence: "Reported · Times Union; Commerce/NIST context supports photonics funding program",
    price: "price context unavailable",
    metric: "",
  },
  {
    id: "2082578803189268855",
    headline: "AXT-Lumentum InP substrate LTA with $43.5M capacity deposit",
    type: "News",
    driver: "Discovery · Candidate ticker",
    confidence: "Rumor · no independent source found during run",
    price: "price context unavailable",
    metric: "",
  },
];

function clean(s) {
  return String(s ?? "")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/·/g, "-")
    .replace(/…/g, "...")
    .replace(/₩/g, "KRW ")
    .trim();
}

const rows = selected.map((item) => {
  const r = byId.get(item.id);
  if (!r) throw new Error(`missing scraped row ${item.id}`);
  return [
    loggedAt,
    age(r.iso),
    "'" + r.id,
    item.headline,
    item.type,
    item.driver,
    r.views || "",
    r.link,
    r.text,
    "@" + r.handle,
    item.confidence,
    item.price,
    item.metric,
  ].map(clean);
});

const tsv = rows.map((r) => r.join("\t")).join("\n") + "\n";
fs.writeFileSync(`${OUT_DIR}/filtered-rows.tsv`, tsv);
fs.writeFileSync(`${OUT_DIR}/filtered-rows.json`, JSON.stringify(rows, null, 2));
console.log(`rows=${rows.length}`);
console.log(rows.map((r) => `${r[9]} | ${r[5]} | ${r[3]} | ${r[10]}`).join("\n"));
