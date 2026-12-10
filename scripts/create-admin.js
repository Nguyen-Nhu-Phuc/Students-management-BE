require("dotenv").config();
const { readFileSync } = require("node:fs");
const bcrypt = require("bcryptjs");
const connectDB = require("../src/utils/connectDB");
const { closePool } = require("../src/db/mysql");
const User = require("../src/models/Users.model");

async function main() {
    const username = process.argv[2]?.trim();
    if (!username || process.stdin.isTTY) {
        throw new Error("Pass the username as an argument and the password through standard input.");
    }
    const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
    if (password.length < 12 || Buffer.byteLength(password) > 72) {
        throw new Error("Password must be at least 12 characters and at most 72 UTF-8 bytes.");
    }
    const hash = await bcrypt.hash(password, 10);
    await connectDB();
    await User.create({ username, password: hash, role: "admin" });
    console.log("Admin account created.");
}

main().catch((error) => {
    console.error(error.code === "ER_DUP_ENTRY" ? "Username already exists." : error.code || error.message);
    process.exitCode = 1;
}).finally(closePool);
