
const env = require("../config/env");
const { verifyToken } = require("../utils/jwt");
const ApiError = require("../utils/ApiError");
const User = require("../models/User");

async function requireAuth(req, res, next) {
  try {
    // Get authentication token from cookie
    const token = req.cookies?.[env.cookieName];

    if (!token) {
      throw ApiError.unauthorized();
    }

    // Verify JWT token
    const payload = verifyToken(token);

    if (!payload?.sub) {
      throw ApiError.unauthorized("Invalid or expired session");
    }

    // Find user in PostgreSQL
    const user = await User.findById(payload.sub);

    if (!user) {
      throw ApiError.unauthorized("Session no longer valid");
    }

    // Attach authenticated user to request
    req.user = user;

    return next();

  } catch (err) {
    if (
      err.name === "JsonWebTokenError" ||
      err.name === "TokenExpiredError"
    ) {
      return next(
        ApiError.unauthorized("Invalid or expired session")
      );
    }

    return next(err);
  }
}

module.exports = { requireAuth };
