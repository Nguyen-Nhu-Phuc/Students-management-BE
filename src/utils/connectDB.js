const { getPool } = require("../db/mysql");
const { initializeRecords } = require("../db/records");

async function connectDB() {
    await getPool().query("SELECT 1");
    if (process.env.MYSQL_INIT_SCHEMA !== "false") await initializeRecords();
}

module.exports = connectDB;
