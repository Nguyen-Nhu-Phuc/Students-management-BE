// services/UserService.js
const bcrypt = require("bcryptjs");
const User = require("../models/Users.model");
const Student = require("../models/Student.model");
const Teacher = require("../models/Teacher.model");
const { issueTokens, sessionMatches, sessionRecord, verifyRefreshToken } = require("../utils/jwt");
const { transaction } = require("../db/mysql");

// Đăng ký
const register = async ({ username, password, role, profileData }) => {
    if (typeof username !== "string" || !username || typeof password !== "string" || !password) {
        throw new Error("Username and password are required");
    }
    if (!["admin", "student", "teacher"].includes(role)) {
        throw new Error("Invalid role");
    }

    const existingUser = await User.findOne({ username });
    if (existingUser) {
        throw new Error("Username already exists");
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    return transaction(async (session) => {
        let linkedDoc = null;
        let roleRef = null;

        if (role === "student") {
            linkedDoc = await Student.create(profileData, { session });
            roleRef = "Student";
        } else if (role === "teacher") {
            linkedDoc = await Teacher.create(profileData, { session });
            roleRef = "Teacher";
        }

        const user = new User({
            username,
            password: hashedPassword,
            role,
            roleRef,
            linkedId: linkedDoc?._id ?? null,
        });
        const { accessToken, refreshToken, record } = issueTokens(user);
        user.refreshToken = record;
        await user.save({ session });

        return { user, accessToken, refreshToken };
    });
};

// Đăng nhập
const login = async ({ username, password }) => {
    if (typeof username !== "string" || typeof password !== "string") {
        throw new Error("Invalid credentials");
    }
    const account = await User.findOne({ username });
    if (!account || !await bcrypt.compare(password, account.password)) {
        throw new Error("Invalid credentials");
    }

    return transaction(async (session) => {
        const user = await User.findById(account._id).session(session).forUpdate();
        if (!user || user.password !== account.password) throw new Error("Invalid credentials");
        const { accessToken, refreshToken, record } = issueTokens(user);
        user.refreshToken = record;
        user.lastLogin = new Date();
        await user.save({ session });

        return { user, accessToken, refreshToken };
    });
};

class InvalidRefreshTokenError extends Error {
    constructor() {
        super("Invalid refresh token");
    }
}

// A refresh token can be consumed only once, even by concurrent requests.
const refreshAccessToken = async (refreshToken) => {
    let claims;
    try {
        claims = verifyRefreshToken(refreshToken);
    } catch {
        throw new InvalidRefreshTokenError();
    }

    return transaction(async (session) => {
        const user = await User.findById(claims.sub).session(session).forUpdate();
        if (!user || user.refreshToken !== sessionRecord(claims.sid, refreshToken) ||
            claims.exp <= Math.floor(Date.now() / 1000)) {
            throw new InvalidRefreshTokenError();
        }
        const { accessToken, refreshToken: nextRefreshToken, record } = issueTokens(user, claims);
        user.refreshToken = record;
        await user.save({ session });

        return { accessToken, refreshToken: nextRefreshToken };
    });
};

const logout = async (userId, sessionId) => {
    await transaction(async (session) => {
        const user = await User.findById(userId).session(session).forUpdate();
        if (!user || !sessionMatches(user.refreshToken, sessionId)) return;
        user.refreshToken = null;
        await user.save({ session });
    });
    return { message: "Logout successful" };
};

const getOneUserService = async (userId) => {
    try {
        const user = await User.findById(userId).select("-password -refreshToken").populate("linkedId");
        return user;
    }

    catch (err) {
        throw new Error(err.message || "Get user failed");
    }

}

module.exports = {
    register,
    login,
    refreshAccessToken,
    InvalidRefreshTokenError,
    logout,
    getOneUserService
};
