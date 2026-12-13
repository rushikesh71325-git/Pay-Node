const express = require("express");
const { z } = require("zod");

const asyncHandler = require("../utils/asyncHandler");
const ApiError = require("../utils/ApiError");
const { requireAuth } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { uploadReceipt } = require("../middleware/upload");
const {aiLimiter} = require("../middleware/rateLimit");
const { query, queryOne } = require("../config/db");
const Settings = require("../models/Settings");
const gemini = require("../services/geminiService");
const { istToday, toDateString } = require("../utils/invoice");

const router = express.Router();
router.use(requireAuth);

const uuidSchema = z.string().uuid();

const reminderSchema = z.object({
  invoiceId: uuidSchema,
  tone: z.enum(["friendly", "firm", "final"]).default("friendly"),
});

const writeNoteSchema = z.object({
  kind: z.enum(["description", "terms"]).default("description"),
  prompt: z.string().trim().max(600).optional(),
  items: z
    .array(
      z.object({
        description: z.string().optional(),
        quantity: z.coerce.number().optional(),
        rate: z.coerce.number().optional(),
      })
    )
    .optional(),
  client: z
    .object({
      name: z.string().optional(),
    })
    .partial()
    .optional(),
});

router.post(
  "/receipt-parse",
  aiLimiter,
  uploadReceipt("file"),
  asyncHandler(async (req, res) => {
    const parsed = await gemini.parseReceipt({
      buffer: req.file.buffer,
      mimeType: req.file.mimetype,
    });

    res.json({ result: parsed });
  })
);

router.post(
  "/business-summary",
  aiLimiter,
  asyncHandler(async (req, res) => {
    const userId = req.user.id;

    const summaryMetrics = await queryOne(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'paid'
           AND date_trunc('month', COALESCE((paid_at AT TIME ZONE 'Asia/Kolkata')::date, issue_date))
             = date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)
           THEN total ELSE 0 END), 0) AS revenue_this_month,
         COALESCE(SUM(CASE WHEN status = 'paid'
           AND date_trunc('month', COALESCE((paid_at AT TIME ZONE 'Asia/Kolkata')::date, issue_date))
             = date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '1 month')
           THEN total ELSE 0 END), 0) AS revenue_last_month,
         COALESCE(SUM(CASE WHEN status <> 'paid' THEN total ELSE 0 END), 0) AS outstanding,
         COUNT(*) FILTER (WHERE status = 'sent' AND due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS overdue_count,
         COALESCE(SUM(CASE WHEN status = 'sent' AND due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN total ELSE 0 END), 0) AS overdue_total
       FROM invoices
       WHERE user_id = $1`,
      [userId]
    );

    const { rows: overdueInvoices } = await query(
      `SELECT c.name AS client, i.invoice_number, i.total,
              ((now() AT TIME ZONE 'Asia/Kolkata')::date - i.due_date) AS days_overdue
       FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       WHERE i.user_id = $1 AND i.status = 'sent' AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
       ORDER BY i.total DESC
       LIMIT 3`,
      [userId]
    );

    const data = {
      revenueThisMonth: Number(summaryMetrics.revenue_this_month),
      revenueLastMonth: Number(summaryMetrics.revenue_last_month),
      outstanding: Number(summaryMetrics.outstanding),
      overdueCount: summaryMetrics.overdue_count,
      overdueTotal: Number(summaryMetrics.overdue_total),
      topOverdue: overdueInvoices.map((row) => ({
        client: row.client,
        invoice: row.invoice_number,
        amount: Number(row.total),
        daysOverdue: row.days_overdue,
      })),
    };

    const summary = await gemini.businessSummary(data);
    res.json({ summary, data });
  })
);

router.post(
  "/payment-reminder",
  aiLimiter,
  validate(reminderSchema),
  asyncHandler(async (req, res) => {
    const invoice = await queryOne(
      `SELECT i.*, c.name AS client_name, c.email AS client_email,
              c.company AS client_company
       FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       WHERE i.id = $1 AND i.user_id = $2`,
      [req.body.invoiceId, req.user.id]
    );

    if (!invoice) {
      throw ApiError.notFound("Invoice not found");
    }

    const settings = await Settings.ensure(req.user.id);
    const daysOverdue = invoice.due_date
      ? Math.max(
          0,
          Math.floor(
            (new Date(`${istToday()}T00:00:00Z`).getTime() -
              new Date(`${toDateString(invoice.due_date)}T00:00:00Z`).getTime()) /
              86_400_000
          )
        )
      : 0;

    const draft = await gemini.paymentReminder({
      tone: req.body.tone,
      invoice: {
        number: invoice.invoice_number,
        total: Number(invoice.total),
        currency: invoice.currency,
        dueDate: invoice.due_date,
      },
      client: {
        name: invoice.client_name,
        company: invoice.client_company,
      },
      company: {
        name: settings.company_name || req.user.name,
      },
      daysOverdue,
    });

    res.json({
      draft,
      meta: {
        daysOverdue,
        to: invoice.client_email,
      },
    });
  })
);

router.post(
  "/write-note",
  aiLimiter,
  validate(writeNoteSchema),
  asyncHandler(async (req, res) => {
    const text = await gemini.writeNote(req.body);
    res.json({ text });
  })
);

module.exports = router;
