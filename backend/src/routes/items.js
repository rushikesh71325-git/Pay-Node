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

const catalogItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional(),
  rate: z.coerce.number().min(0).max(100_000_000).default(0),
  unit: z.string().trim().max(24).optional(),
});

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      "SELECT * FROM catalog_items WHERE user_id = $1 ORDER BY name ASC",
      [req.user.id]
    );

    res.json({
      items: rows.map((row) => ({
        ...row,
        rate: Number(row.rate),
      })),
    });
  })
);

router.post(
  "/",
  validate(catalogItemSchema),
  asyncHandler(async (req, res) => {
    const payload = req.body;
    const item = await queryOne(
      `INSERT INTO catalog_items (user_id, name, description, rate, unit)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        req.user.id,
        payload.name,
        payload.description || "",
        payload.rate,
        payload.unit || "",
      ]
    );

    res.status(201).json({
      item: {
        ...item,
        rate: Number(item.rate),
      },
    });
  })
);

router.patch(
  "/:id",
  validate(idParamSchema, "params"),
  validate(catalogItemSchema.partial()),
  asyncHandler(async (req, res) => {
    const updatableFields = ["name", "description", "rate", "unit"];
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

    const item = await queryOne(
      `UPDATE catalog_items
       SET ${sets.join(", ")}, updated_at = now()
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      values
    );

    if (!item) {
      throw ApiError.notFound("Item not found");
    }

    res.json({
      item: {
        ...item,
        rate: Number(item.rate),
      },
    });
  })
);

router.delete(
  "/:id",
  validate(idParamSchema, "params"),
  asyncHandler(async (req, res) => {
    const deleted = await query(
      "DELETE FROM catalog_items WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );

    if (!deleted.rowCount) {
      throw ApiError.notFound("Item not found");
    }

    res.json({ ok: true });
  })
);

module.exports = router;
