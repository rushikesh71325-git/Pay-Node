const ApiError = require("../utils/ApiError");

const validate = (schema, source = "body") => (req, res, next) => {
  const original = req[source];
  const result = schema.safeParse(original);
  if (!result.success) {
    return next(ApiError.badRequest("Validation failed", result.error.issues));
  }
  if (
    req.method === "PATCH" &&
    source === "body" &&
    original &&
    typeof original === "object" &&
    !Array.isArray(original)
  ) {
    const filtered = {};
    for (const key of Object.keys(result.data)) {
      if (Object.prototype.hasOwnProperty.call(original, key)) {
        filtered[key] = result.data[key];
      }
    }
    req[source] = filtered;
  } else {
    req[source] = result.data;
  }
  next();
};

module.exports = { validate };
