const express = require("express");

const asyncHandler = require("../utils/asyncHandler");
const { requireAuth } = require("../middleware/auth");
const { query, queryOne } = require("../config/db");

const router = express.Router();
router.use(requireAuth);

const toNum = (value) => Number(value) || 0;

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const userId = req.user.id;

    const totals = await queryOne(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'paid' THEN total ELSE 0 END), 0) AS revenue,
         COALESCE(SUM(CASE WHEN status <> 'paid' THEN total ELSE 0 END), 0) AS outstanding,
         COUNT(*)::int AS invoice_count
       FROM invoices
       WHERE user_id = $1`,
      [userId]
    );

    const expenseSummary = await queryOne(
      "SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE user_id = $1",
      [userId]
    );

    const { rows: monthly } = await query(
      `WITH months AS (
         SELECT date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) - (n || ' month')::interval AS m
         FROM generate_series(0, 5) n
       )
       SELECT to_char(months.m, 'Mon') AS label,
              to_char(months.m, 'YYYY-MM') AS ym,
              COALESCE((
                SELECT SUM(i.total)
                FROM invoices i
                WHERE i.user_id = $1
                  AND i.status = 'paid'
                  AND date_trunc('month', COALESCE((i.paid_at AT TIME ZONE 'Asia/Kolkata')::date, i.issue_date)) = months.m
              ), 0) AS revenue,
              COALESCE((
                SELECT SUM(e.amount)
                FROM expenses e
                WHERE e.user_id = $1
                  AND date_trunc('month', e.expense_date) = months.m
              ), 0) AS expenses
       FROM months
       ORDER BY months.m ASC`,
      [userId]
    );

    const aging = await queryOne(
      `SELECT
         COALESCE(SUM(CASE WHEN due_date IS NULL OR due_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date THEN total ELSE 0 END), 0) AS current,
         COALESCE(SUM(CASE WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date BETWEEN 1 AND 30 THEN total ELSE 0 END), 0) AS d30,
         COALESCE(SUM(CASE WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date BETWEEN 31 AND 60 THEN total ELSE 0 END), 0) AS d60,
         COALESCE(SUM(CASE WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date BETWEEN 61 AND 90 THEN total ELSE 0 END), 0) AS d90,
         COALESCE(SUM(CASE WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date > 90 THEN total ELSE 0 END), 0) AS d90plus
       FROM invoices
       WHERE user_id = $1 AND status = 'sent'`,
      [userId]
    );

    const { rows: topClients } = await query(
      `SELECT c.id, c.name,
              COALESCE(SUM(i.total), 0) AS billed,
              COALESCE(SUM(CASE WHEN i.status = 'paid' THEN i.total ELSE 0 END), 0) AS paid
       FROM clients c
       JOIN invoices i ON i.client_id = c.id
       WHERE c.user_id = $1
       GROUP BY c.id
       ORDER BY billed DESC
       LIMIT 5`,
      [userId]
    );

    const statusBreakdown = await queryOne(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'draft' THEN total ELSE 0 END), 0) AS draft,
         COALESCE(SUM(CASE WHEN status = 'sent' AND (due_date IS NULL OR due_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date) THEN total ELSE 0 END), 0) AS sent,
         COALESCE(SUM(CASE WHEN status = 'sent' AND due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN total ELSE 0 END), 0) AS overdue,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN total ELSE 0 END), 0) AS paid
       FROM invoices
       WHERE user_id = $1`,
      [userId]
    );

    const revenue = toNum(totals.revenue);
    const expenses = toNum(expenseSummary.total);

    res.json({
      totals: {
        revenue,
        expenses,
        netProfit: Math.round((revenue - expenses) * 100) / 100,
        outstanding: toNum(totals.outstanding),
        invoiceCount: totals.invoice_count,
      },
      monthly: monthly.map((row) => ({
        label: row.label,
        ym: row.ym,
        revenue: toNum(row.revenue),
        expenses: toNum(row.expenses),
      })),
      aging: [
        { bucket: "Current", value: toNum(aging.current) },
        { bucket: "1-30d", value: toNum(aging.d30) },
        { bucket: "31-60d", value: toNum(aging.d60) },
        { bucket: "61-90d", value: toNum(aging.d90) },
        { bucket: "90d+", value: toNum(aging.d90plus) },
      ],
      topClients: topClients.map((client) => ({
        id: client.id,
        name: client.name,
        billed: toNum(client.billed),
        paid: toNum(client.paid),
      })),
      statusBreakdown: [
        { name: "Draft", value: toNum(statusBreakdown.draft), key: "draft" },
        { name: "Sent", value: toNum(statusBreakdown.sent), key: "sent" },
        {
          name: "Overdue",
          value: toNum(statusBreakdown.overdue),
          key: "overdue",
        },
        { name: "Paid", value: toNum(statusBreakdown.paid), key: "paid" },
      ],
    });
  })
);

module.exports = router;
