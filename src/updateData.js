require("dotenv").config();
const connectDB = require("./utils/connectDB");
const { closePool } = require("./db/mysql");
const ScoreType = require("./models/ScoreSetting.model");

async function main() {
    try {
        await connectDB();
        const { modifiedCount } = await ScoreType.updateMany({}, { status: "active" });
        console.log(`Updated ${modifiedCount} score types`);
    } finally {
        await closePool();
    }
}

main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
});
