const { createHash, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { ObjectId } = require("../db/schema");

const ISSUER = "schools-backend";
const AUDIENCE = "schools-api";
const ACCESS_LIFETIME_SECONDS = 15 * 60;
const SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_RECORD = /^([0-9a-f-]{36}):[0-9a-f]{64}$/;

function jwtSecrets() {
    const access = process.env.ACCESS_TOKEN_SECRET;
    const refresh = process.env.REFRESH_TOKEN_SECRET;
    if (Buffer.byteLength(access?.trim() ?? "") < 32 ||
        Buffer.byteLength(refresh?.trim() ?? "") < 32 || access === refresh) {
        throw new Error("Configure distinct JWT secrets of at least 32 bytes");
    }
    return { access, refresh };
}

function sessionRecord(sessionId, refreshToken) {
    const digest = createHash("sha256").update(refreshToken).digest("hex");
    return `${sessionId}:${digest}`;
}

function sessionMatches(record, sessionId) {
    return typeof sessionId === "string" && SESSION_ID.test(sessionId) &&
        typeof record === "string" && SESSION_RECORD.exec(record)?.[1] === sessionId;
}

function issueTokens(user, session) {
    const now = Math.floor(Date.now() / 1000);
    const sid = session?.sid ?? randomUUID();
    const sessionExpiresAt = session?.exp ?? now + SESSION_LIFETIME_SECONDS;
    const secrets = jwtSecrets();
    const options = { algorithm: "HS256", issuer: ISSUER, audience: AUDIENCE, subject: user._id };
    const accessToken = jwt.sign({
        id: user._id,
        role: user.role,
        username: user.username,
        linkedId: user.linkedId,
        sid,
        tokenUse: "access",
        iat: now,
        exp: Math.min(now + ACCESS_LIFETIME_SECONDS, sessionExpiresAt),
    }, secrets.access, { ...options, jwtid: randomUUID() });
    const refreshToken = jwt.sign({
        sid,
        tokenUse: "refresh",
        iat: now,
        exp: sessionExpiresAt,
    }, secrets.refresh, { ...options, jwtid: randomUUID() });

    return { accessToken, refreshToken, record: sessionRecord(sid, refreshToken) };
}

function verifyJWT(token, use, secret) {
    const claims = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: ISSUER,
        audience: AUDIENCE,
    });
    if (claims.tokenUse !== use || !ObjectId.isValid(claims.sub) ||
        typeof claims.sid !== "string" || !SESSION_ID.test(claims.sid) ||
        typeof claims.jti !== "string" || !SESSION_ID.test(claims.jti) ||
        !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp)) {
        throw new Error("Invalid token claims");
    }
    return claims;
}

function verifyAccessToken(token) {
    return verifyJWT(token, "access", jwtSecrets().access);
}

function verifyRefreshToken(token) {
    return verifyJWT(token, "refresh", jwtSecrets().refresh);
}

module.exports = {
    issueTokens, jwtSecrets, sessionMatches, sessionRecord, verifyAccessToken, verifyRefreshToken,
};
