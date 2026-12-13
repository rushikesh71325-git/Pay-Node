const express = require("express");
const { z } = require("zod");

const asyncHandler = require("../utils/asyncHandler");
const ApiError = require("../utils/ApiError");
const { requireAuth } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { query, queryOne } = require("../config/db");

const router = express.Router();
router.use(requireAuth);

const uuidSchema = z.string().uuid("Invalid id");
const idParamSchema = z.object({ id: uuidSchema });
const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .optional();

const expenseSchema = z.object({
  vendor: z.string().trim().max(160).optional(),
  category: z.string().trim().max(60).optional(),
  expense_date: dateStringSchema,
  amount: z.coerce.number().min(0).max(100_000_000).default(0),
  currency: z.enum(["INR"]).optional(),
  notes: z.string().trim().max(1000).optional(),
});

const toNum = (value) => Number(value) || 0;
const serializeExpense = (row) => ({
  ...row,
  amount: toNum(row.amount),
});

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const params = [req.user.id];
    const where = ["user_id = $1"];

    if (req.query.category && req.query.category !== "all") {
      params.push(req.query.category);
      where.push(`category = $${params.length}`);
    }

    if (req.query.month) {
      params.push(`${req.query.month}-01`);
      where.push(
        `date_trunc('month', expense_date) = date_trunc('month', $${params.length}::date)`
      );
    }

    const { rows } = await query(
      `SELECT *
       FROM expenses
       WHERE ${where.join(" AND ")}
       ORDER BY expense_date DESC, created_at DESC`,
      params
    );

    const totals = await queryOne(
      `SELECT
         COALESCE(SUM(amount), 0) AS total,
         COALESCE(SUM(CASE
           WHEN date_trunc('month', expense_date) = date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)
           THEN amount ELSE 0 END), 0) AS this_month
       FROM expenses
       WHERE user_id = $1`,
      [req.user.id]
    );

    const { rows: categoryRows } = await query(
      `SELECT DISTINCT category
       FROM expenses
       WHERE user_id = $1 AND category <> ''
       ORDER BY category`,
      [req.user.id]
    );

    res.json({
      expenses: rows.map(serializeExpense),
      totals: {
        total: toNum(totals.total),
        thisMonth: toNum(totals.this_month),
      },
      categories: categoryRows.map((row) => row.category),
    });
  })
);

router.post(
  "/",
  validate(expenseSchema),
  asyncHandler(async (req, res) => {
    const payload = req.body;
    const created = await queryOne(
      `INSERT INTO expenses (user_id, vendor, category, expense_date, amount, currency, notes)
       VALUES ($1, $2, $3, COALESCE($4, (now() AT TIME ZONE 'Asia/Kolkata')::date), $5, $6, $7)
       RETURNING *`,
      [
        req.user.id,
        payload.vendor || "",
        payload.category || "General",
        payload.expense_date || null,
        payload.amount,
        payload.currency || "INR",
        payload.notes || "",
      ]
    );

    res.status(201).json({ expense: serializeExpense(created) });
  })
);

router.patch(
  "/:id",
  validate(idParamSchema, "params"),
  validate(expenseSchema.partial()),
  asyncHandler(async (req, res) => {
    const updatableFields = [
      "vendor",
      "category",
      "expense_date",
      "amount",
      "currency",
      "notes",
    ];
    const sets = [];
    const values = [req.params.id, req.user.id];

    for (const field of updatableFields) {
      if (req.body[field] !== undefined) {
        values.push(req.body[field]);
        sets.push(`${field} = $${values.length}`);
      }
    }

    if (!sets.length) {
      throw ApiError.badRequest("No fields to update");
    }

    const updated = await queryOne(
      `UPDATE expenses
       SET ${sets.join(", ")}, updated_at = now()
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      values
    );

    if (!updated) {
      throw ApiError.notFound("Expense not found");
    }

    res.json({ expense: serializeExpense(updated) });
  })
);

router.delete(
  "/:id",
  validate(idParamSchema, "params"),
  asyncHandler(async (req, res) => {
    const deleted = await query(
      "DELETE FROM expenses WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );

    if (!deleted.rowCount) {
      throw ApiError.notFound("Expense not found");
    }

    res.json({ ok: true });
  })
);

module.exports = router;
