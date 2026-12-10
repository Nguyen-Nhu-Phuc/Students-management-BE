const mysql = require("../db/model");
const { Schema } = mysql;

const TokenBlacklistSchema = new Schema(
    {
        token: {
            type: String,
            required: true,
            unique: true,
            sqlType: "VARCHAR(3072) CHARACTER SET ascii COLLATE ascii_bin",
        },
        userId: {
            type: Schema.Types.ObjectId,
            ref: "Users",
            required: true,
        },
        expiresAt: {
            type: Date,
            required: true,
        },
    },
    { timestamps: true }
);

TokenBlacklistSchema.index({ expiresAt: 1 });

module.exports = mysql.model("TokenBlacklist", TokenBlacklistSchema);
