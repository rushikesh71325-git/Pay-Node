const express = require("express");
const { z } = require("zod");

const asyncHandler = require("../utils/asyncHandler");
const ApiError = require("../utils/ApiError");
const { requireAuth } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { query, queryOne, withTransaction } = require("../config/db");
const Settings = require("../models/Settings");
const { computeTotals, serializeInvoice } = require("../utils/invoice");

const router = express.Router();
router.use(requireAuth);

const uuidSchema = z.string().uuid("Invalid id");
const idParamSchema = z.object({ id: uuidSchema });
const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .optional();

const lineItemSchema = z.object({
  description: z.string().trim().max(500).default(""),
  quantity: z.coerce.number().min(0).max(1_000_000).default(1),
  rate: z.coerce.number().min(0).max(100_000_000).default(0),
});

const createInvoiceSchema = z.object({
  client_id: uuidSchema.nullish(),
  invoice_number: z.string().trim().max(40).optional(),
  status: z.enum(["draft", "sent", "paid"]).default("draft"),
  issue_date: dateStringSchema,
  due_date: dateStringSchema,
  currency: z.enum(["INR"]).default("INR"),
  tax_rate: z.coerce.number().min(0).max(100).default(18),
  discount: z.coerce.number().min(0).max(100_000_000).default(0),
  notes: z.string().trim().max(4000).default(""),
  terms: z.string().trim().max(2000).default(""),
  items: z.array(lineItemSchema).default([]),
});

const statusSchema = z.object({
  status: z.enum(["draft", "sent", "paid"]),
});

async function loadInvoice(userId, invoiceId) {
  const invoice = await queryOne(
    `SELECT i.*, c.name AS client_name, c.email AS client_email,
            c.company AS client_company, c.address AS client_address
     FROM invoices i
     LEFT JOIN clients c ON c.id = i.client_id
     WHERE i.id = $1 AND i.user_id = $2`,
    [invoiceId, userId]
  );

  if (!invoice) {
    throw ApiError.notFound("Invoice not found");
  }

  const { rows: items } = await query(
    `SELECT id, description, quantity, rate, amount, position
     FROM invoice_items
     WHERE invoice_id = $1
     ORDER BY position ASC`,
    [invoiceId]
  );

  return serializeInvoice(invoice, items);
}

async function replaceItems(dbClient, invoiceId, items) {
  await dbClient.query("DELETE FROM invoice_items WHERE invoice_id = $1", [
    invoiceId,
  ]);

  for (const item of items) {
    await dbClient.query(
      `INSERT INTO invoice_items
         (invoice_id, description, quantity, rate, amount, position)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        invoiceId,
        item.description,
        item.quantity,
        item.rate,
        item.amount,
        item.position,
      ]
    );
  }
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const {
      status,
      client_id,
      search,
      sort = "issue_date",
      order = "desc",
    } = req.query;

    const params = [req.user.id];
    const where = ["i.user_id = $1"];

    if (client_id) {
      params.push(client_id);
      where.push(`i.client_id = $${params.length}`);
    }

    if (status && status !== "all") {
      if (status === "overdue") {
        where.push("i.status = 'sent' AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date");
      } else if (status === "sent") {
        where.push(
          "i.status = 'sent' AND (i.due_date IS NULL OR i.due_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date)"
        );
      } else {
        params.push(status);
        where.push(`i.status = $${params.length}`);
      }
    }

    if (search) {
      params.push(`%${search}%`);
      where.push(
        `(i.invoice_number ILIKE $${params.length} OR c.name ILIKE $${params.length})`
      );
    }

    const sortableColumns = {
      issue_date: "i.issue_date",
      total: "i.total",
      due_date: "i.due_date",
      created_at: "i.created_at",
    };

    const sortColumn = sortableColumns[sort] || "i.issue_date";
    const sortDirection = order === "asc" ? "ASC" : "DESC";

    const { rows } = await query(
      `SELECT i.*, c.name AS client_name, c.company AS client_company
       FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       WHERE ${where.join(" AND ")}
       ORDER BY ${sortColumn} ${sortDirection}, i.created_at DESC`,
      params
    );

    res.json({ invoices: rows.map((row) => serializeInvoice(row)) });
  })
);

router.get(
  "/:id",
  validate(idParamSchema, "params"),
  asyncHandler(async (req, res) => {
    const invoice = await loadInvoice(req.user.id, req.params.id);
    res.json({ invoice });
  })
);

router.post(
  "/",
  validate(createInvoiceSchema),
  asyncHandler(async (req, res) => {
    const payload = req.body;
    const totals = computeTotals(payload.items, payload.tax_rate, payload.discount);
    const invoiceNumber =
      payload.invoice_number ||
      (await Settings.nextInvoiceNumber(req.user.id));

    const createdInvoice = await withTransaction(async (dbClient) => {
      const { rows } = await dbClient.query(
        `INSERT INTO invoices
           (user_id, client_id, invoice_number, status, issue_date, due_date,
            currency, tax_rate, discount, subtotal, tax_amount, total,
            notes, terms, paid_at)
         VALUES
           ($1, $2, $3, $4, COALESCE($5, (now() AT TIME ZONE 'Asia/Kolkata')::date), $6,
            $7, $8, $9, $10, $11, $12,
            $13, $14, $15)
         RETURNING *`,
        [
          req.user.id,
          payload.client_id || null,
          invoiceNumber,
          payload.status,
          payload.issue_date || null,
          payload.due_date || null,
          payload.currency,
          payload.tax_rate,
          totals.discount,
          totals.subtotal,
          totals.taxAmount,
          totals.total,
          payload.notes,
          payload.terms,
          payload.status === "paid" ? new Date() : null,
        ]
      );

      const inserted = rows[0];
      await replaceItems(dbClient, inserted.id, totals.items);
      return inserted;
    });

    const fullInvoice = await loadInvoice(req.user.id, createdInvoice.id);
    res.status(201).json({ invoice: fullInvoice });
  })
);

router.patch(
  "/:id",
  validate(idParamSchema, "params"),
  validate(createInvoiceSchema.partial()),
  asyncHandler(async (req, res) => {
    const existing = await queryOne(
      "SELECT * FROM invoices WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );

    if (!existing) {
      throw ApiError.notFound("Invoice not found");
    }

    const payload = req.body;
    const taxRate = payload.tax_rate ?? Number(existing.tax_rate);
    const discount = payload.discount ?? Number(existing.discount);

    await withTransaction(async (dbClient) => {
      let totals = null;

      if (payload.items) {
        totals = computeTotals(payload.items, taxRate, discount);
      } else if (
        payload.tax_rate !== undefined ||
        payload.discount !== undefined
      ) {
        const { rows: currentItems } = await dbClient.query(
          `SELECT description, quantity, rate
           FROM invoice_items
           WHERE invoice_id = $1
           ORDER BY position`,
          [existing.id]
        );
        totals = computeTotals(currentItems, taxRate, discount);
      }

      const sets = [];
      const values = [existing.id];
      const addField = (column, value) => {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      };

      if (payload.client_id !== undefined) {
        addField("client_id", payload.client_id || null);
      }
      if (payload.invoice_number !== undefined) {
        addField("invoice_number", payload.invoice_number);
      }
      if (payload.status !== undefined) {
        addField("status", payload.status);
        addField("paid_at", payload.status === "paid" ? new Date() : null);
      }
      if (payload.issue_date !== undefined) {
        addField("issue_date", payload.issue_date);
      }
      if (payload.due_date !== undefined) {
        addField("due_date", payload.due_date || null);
      }
      if (payload.currency !== undefined) {
        addField("currency", payload.currency);
      }
      if (payload.notes !== undefined) {
        addField("notes", payload.notes);
      }
      if (payload.terms !== undefined) {
        addField("terms", payload.terms);
      }

      if (totals) {
        addField("tax_rate", taxRate);
        addField("discount", totals.discount);
        addField("subtotal", totals.subtotal);
        addField("tax_amount", totals.taxAmount);
        addField("total", totals.total);
      }

      if (sets.length) {
        await dbClient.query(
          `UPDATE invoices
           SET ${sets.join(", ")}, updated_at = now()
           WHERE id = $1`,
          values
        );
      }

      if (totals && payload.items) {
        await replaceItems(dbClient, existing.id, totals.items);
      }
    });

    const updatedInvoice = await loadInvoice(req.user.id, existing.id);
    res.json({ invoice: updatedInvoice });
  })
);

router.patch(
  "/:id/status",
  validate(idParamSchema, "params"),
  validate(statusSchema),
  asyncHandler(async (req, res) => {
    const { status } = req.body;
    const updated = await queryOne(
      `UPDATE invoices
       SET status = $3, paid_at = $4, updated_at = now()
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [
        req.params.id,
        req.user.id,
        status,
        status === "paid" ? new Date() : null,
      ]
    );

    if (!updated) {
      throw ApiError.notFound("Invoice not found");
    }

    const invoice = await loadInvoice(req.user.id, req.params.id);
    res.json({ invoice });
  })
);

router.delete(
  "/:id",
  validate(idParamSchema, "params"),
  asyncHandler(async (req, res) => {
    const result = await query(
      "DELETE FROM invoices WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );

    if (!result.rowCount) {
      throw ApiError.notFound("Invoice not found");
    }

    res.json({ ok: true });
  })
);

module.exports = router;
