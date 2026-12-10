// middleware/authMiddleware.js
const User = require("../models/Users.model");
const { sessionMatches, verifyAccessToken } = require("../utils/jwt");

const verifyToken = async (req, res, next) => {
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? "");
    if (!match) return res.status(401).json({ message: "Access token missing" });
    const [, token] = match;

    let decoded;
    try {
        decoded = verifyAccessToken(token);
    } catch {
        return res.status(403).json({ message: "Invalid or expired token" });
    }

    const user = await User.findById(decoded.sub).select("username role linkedId refreshToken");
    if (!user || !sessionMatches(user.refreshToken, decoded.sid)) {
        return res.status(401).json({ message: "Session is no longer active" });
    }
    req.user = { id: user._id, username: user.username, role: user.role, linkedId: user.linkedId };
    req.sessionId = decoded.sid;
    next();
};

// Middleware phân quyền
const authorizeRoles = (...roles) => {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({ message: "Forbidden: insufficient role" });
        }
        next();
    };
};

module.exports = { verifyToken, authorizeRoles };
