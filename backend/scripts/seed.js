const { pool } = require("../src/config/db");
const { SCHEMA_SQL } = require("../src/config/schema");
const User = require("../src/models/User");
const Settings = require("../src/models/Settings");
const { computeTotals } = require("../src/utils/invoice");

const DEMO = {
  email: "priya@example.com",
  password: "Test@1234",
  name: "Priya Sharma",
};

const NUM_CLIENTS = 28;
const NUM_INVOICES = 84;
const NUM_EXPENSES = 49;
const SPREAD_DAYS = 330;
const GST_RATE = 18;

const COMPANY_NAMES = [
  "Navrang Retail",
  "Ujjwal Studios",
  "Sagar & Co.",
  "Shakti Fitness",
  "Shikhar Media",
  "Kavach Security",
  "Prakash Analytics",
  "Tamra Design",
  "Nadi Legal",
  "Disha Partners",
  "Uttar Traders",
  "Neel Labs",
  "Arogya Health",
  "Aangan Realty",
  "Rangmanch Creative",
  "Karigar Works",
  "Chandan & Neem",
  "Swaad Foods",
  "Gati Logistics",
  "Unnati Ventures",
  "Yantra Robotics",
  "Gulmohar Cafe",
  "Moti Interactive",
  "Deepstambh Financial",
  "Konkan Marine",
  "Hariyali Co",
  "Vastra Apparel",
  "Garuda Aviation",
];

// Street, city and PIN stay together so every address is consistent.
const ADDRESSES = [
  "MG Road, Bengaluru 560001",
  "Linking Road, Bandra West, Mumbai 400050",
  "Connaught Place, New Delhi 110001",
  "Banjara Hills, Hyderabad 500034",
  "FC Road, Pune 411004",
  "Anna Salai, Chennai 600002",
  "Park Street, Kolkata 700016",
  "CG Road, Ahmedabad 380009",
  "MI Road, Jaipur 302001",
  "MG Road, Kochi 682016",
];

// Rates in INR.
const CATALOG = [
  ["Brand & UI design sprint", "One-week design engagement", 150000, "project"],
  ["Frontend development", "React / TypeScript build", 2000, "hour"],
  ["Backend API development", "Node / Postgres build", 2500, "hour"],
  ["Monthly retainer - support", "Ongoing support & maintenance", 60000, "month"],
  ["Consultation & discovery", "Strategy and scoping call", 3000, "hour"],
  ["Performance audit", "Full performance review", 45000, "project"],
  ["UX research study", "Interviews + synthesis", 120000, "project"],
  ["Mobile app development", "React Native build", 2800, "hour"],
  ["DevOps & CI/CD setup", "Pipelines and infra", 3000, "hour"],
  ["SEO optimisation", "Technical SEO pass", 40000, "project"],
  ["Content & copywriting", "Marketing copy", 1500, "hour"],
  ["Logo & brand identity", "Full identity package", 140000, "project"],
  ["Database optimisation", "Query + schema tuning", 3200, "hour"],
  ["Security assessment", "Pentest & report", 200000, "project"],
];

// [vendor, category, min INR, max INR]
const EXPENSE_VENDORS = [
  ["Adobe", "Software", 2000, 7000],
  ["Figma", "Software", 1000, 5000],
  ["GitHub", "Software", 350, 3700],
  ["Google Workspace", "Software", 900, 6000],
  ["Notion", "Software", 700, 3500],
  ["Linear", "Software", 700, 4000],
  ["AWS", "Hosting", 6500, 22000],
  ["Vercel", "Hosting", 1700, 12500],
  ["Neon", "Hosting", 1600, 10000],
  ["Chai Point", "Meals", 200, 1500],
  ["Saravana Bhavan", "Meals", 800, 4500],
  ["Haldiram's", "Meals", 300, 2000],
  ["Ola", "Travel", 150, 1200],
  ["IndiGo", "Travel", 4000, 15000],
  ["Taj Hotels", "Travel", 6000, 18000],
  ["WeWork India", "Office", 12000, 30000],
  ["Gupta Stationery", "Office", 300, 4000],
  ["Apple Store", "Equipment", 8000, 180000],
  ["Croma", "Equipment", 3000, 60000],
  ["Meta Ads", "Marketing", 3000, 40000],
  ["Google Ads", "Marketing", 4000, 50000],
  ["LinkedIn", "Marketing", 2000, 20000],
];

const PAYMENT_METHODS = ["UPI", "NEFT", "RTGS", "IMPS", "Card", "Cheque"];

const rand = (n) => Math.floor(Math.random() * n);
const pick = (arr) => arr[rand(arr.length)];
const round2 = (n) => Math.round(n * 100) / 100;
const slug = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 16);

// YYYY-MM-DD as seen in India.
const istDate = (d) =>
  d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

function isoDaysAgo(n) {
  return istDate(new Date(Date.now() - n * 86_400_000));
}

function addDays(iso, days) {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function phone() {
  return `+91 90000 ${10000 + rand(90000)}`;
}

async function run() {
  console.log(`\nSeeding demo data for ${DEMO.email}...\n`);
  await pool.query(SCHEMA_SQL);

  const passwordHash = await User.hashPassword(DEMO.password);
  let user = await User.findByEmail(DEMO.email);
  if (user) {
    await pool.query(
      "UPDATE users SET name=$2, password_hash=$3, updated_at=now() WHERE id=$1",
      [user.id, DEMO.name, passwordHash]
    );
    console.log(`User ready: ${DEMO.email} (existing)`);
  } else {
    user = await User.create({
      name: DEMO.name,
      email: DEMO.email,
      passwordHash,
    });
    console.log(`User ready: ${DEMO.email} (created)`);
  }

  const uid = user.id;

  await Settings.ensure(uid);
  await Settings.update(uid, {
    company_name: "Sharma Design Studio",
    address: "12, 100 Feet Road, Indiranagar, Bengaluru 560038",
    email: DEMO.email,
    phone: "+91 90000 00000",
    currency: "INR",
    tax_rate: GST_RATE,
    invoice_prefix: "INV-",
  });

  await pool.query("DELETE FROM payments WHERE user_id=$1", [uid]);
  await pool.query("DELETE FROM expenses WHERE user_id=$1", [uid]);
  await pool.query("DELETE FROM catalog_items WHERE user_id=$1", [uid]);
  await pool.query("DELETE FROM invoices WHERE user_id=$1", [uid]);
  await pool.query("DELETE FROM clients WHERE user_id=$1", [uid]);

  const clientIds = [];
  for (let i = 0; i < NUM_CLIENTS; i++) {
    const name = COMPANY_NAMES[i % COMPANY_NAMES.length];
    const company = name.replace(
      / (Studios|Co\.?|Partners|Labs|Ventures|Interactive|Traders)$/i,
      ""
    );
    const { rows } = await pool.query(
      `INSERT INTO clients (user_id, name, email, company, phone, address)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [
        uid,
        name,
        `billing@${slug(name)}.example.com`,
        company,
        phone(),
        `${1 + rand(200)}, ${pick(ADDRESSES)}`,
      ]
    );
    clientIds.push(rows[0].id);
  }
  console.log(`Created ${clientIds.length} clients`);

  for (const [name, description, rate, unit] of CATALOG) {
    await pool.query(
      `INSERT INTO catalog_items (user_id, name, description, rate, unit) VALUES ($1,$2,$3,$4,$5)`,
      [uid, name, description, rate, unit]
    );
  }
  console.log(`Created ${CATALOG.length} catalog items`);

  let seq = 1;
  let paidCount = 0;

  for (let i = 0; i < NUM_INVOICES; i++) {
    const issuedDaysAgo = rand(SPREAD_DAYS);
    const issue = isoDaysAgo(issuedDaysAgo);
    const due = addDays(issue, [15, 30, 30, 45][rand(4)]);

    const lineCount = 1 + rand(4);
    const items = [];
    for (let j = 0; j < lineCount; j++) {
      const [name, , rate, unit] = pick(CATALOG);
      const qty = unit === "hour" ? pick([8, 12, 16, 20, 24, 32, 40]) : 1;
      items.push({ description: name, quantity: qty, rate });
    }

    const taxRate = Math.random() < 0.7 ? GST_RATE : 0;
    const discount =
      Math.random() < 0.15 ? [2000, 3000, 5000, 10000][rand(4)] : 0;
    const totals = computeTotals(items, taxRate, discount);

    const roll = Math.random();
    let status;
    if (roll < 0.6) status = "paid";
    else if (roll < 0.85) status = "sent";
    else status = "draft";

    let paidAt = null;
    if (status === "paid") {
      const paidDaysAgo = Math.max(
        0,
        issuedDaysAgo - rand(Math.min(35, issuedDaysAgo + 1))
      );
      paidAt = isoDaysAgo(paidDaysAgo);
      paidCount++;
    }

    const number = `INV-${String(seq).padStart(4, "0")}`;
    seq++;

    const { rows } = await pool.query(
      `INSERT INTO invoices
        (user_id, client_id, invoice_number, status, issue_date, due_date,
         currency, tax_rate, discount, subtotal, tax_amount, total, notes, terms, paid_at)
       VALUES ($1,$2,$3,$4,$5,$6,'INR',$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [
        uid,
        pick(clientIds),
        number,
        status,
        issue,
        due,
        taxRate,
        totals.discount,
        totals.subtotal,
        totals.taxAmount,
        totals.total,
        "Thank you for your business.",
        "Payment due within 30 days.",
        paidAt,
      ]
    );
    const invId = rows[0].id;

    let pos = 0;
    for (const it of totals.items) {
      await pool.query(
        `INSERT INTO invoice_items (invoice_id, description, quantity, rate, amount, position)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [invId, it.description, it.quantity, it.rate, it.amount, pos++]
      );
    }

    if (status === "paid") {
      await pool.query(
        `INSERT INTO payments (user_id, invoice_id, amount, method, paid_on, notes)
         VALUES ($1,$2,$3,$4,$5,'')`,
        [uid, invId, totals.total, pick(PAYMENT_METHODS), paidAt]
      );
    }
  }

  await pool.query("UPDATE company_settings SET next_seq=$2 WHERE user_id=$1", [
    uid,
    seq,
  ]);
  console.log(
    `Created ${NUM_INVOICES} invoices (${paidCount} paid + payments)`
  );

  for (let i = 0; i < NUM_EXPENSES; i++) {
    const [vendor, category, min, max] = pick(EXPENSE_VENDORS);
    const amount = round2(min + Math.random() * (max - min));
    await pool.query(
      `INSERT INTO expenses (user_id, vendor, category, expense_date, amount, currency, notes)
       VALUES ($1,$2,$3,$4,$5,'INR','')`,
      [uid, vendor, category, isoDaysAgo(rand(SPREAD_DAYS)), amount]
    );
  }
  console.log(`Created ${NUM_EXPENSES} expenses`);

  console.log("\n✅ Seed complete.");
  console.log("  Login:    " + DEMO.email);
  console.log("  Password: " + DEMO.password + "\n");
}

run()
  .catch((err) => {
    console.error("\n❌ Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });