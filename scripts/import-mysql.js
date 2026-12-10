require("dotenv").config();
const { createReadStream } = require("node:fs");
const { readdir } = require("node:fs/promises");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { closePool, transaction } = require("../src/db/mysql");
const { records } = require("../src/db/records");
const connectDB = require("../src/utils/connectDB");

function fromExtendedJSON(value) {
    if (Array.isArray(value)) return value.map(fromExtendedJSON);
    if (!value || typeof value !== "object") return value;
    if (Object.hasOwn(value, "$oid")) return value.$oid;
    if (Object.hasOwn(value, "$date")) {
        return new Date(typeof value.$date === "string" ? value.$date : Number(value.$date.$numberLong));
    }
    for (const key of ["$numberInt", "$numberLong", "$numberDouble", "$numberDecimal"]) {
        if (Object.hasOwn(value, key)) return Number(value[key]);
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fromExtendedJSON(item)]));
}

async function main() {
    const directory = process.argv[2];
    if (!directory) throw new Error("Usage: npm run import:mysql -- /path/to/mongoexport-directory");
    const files = (await readdir(directory)).filter((file) => Object.hasOwn(records, file.replace(/\.json$/, "")) && file.endsWith(".json"));
    if (!files.length) throw new Error("No recognized collection exports found");
    await connectDB();
    const counts = await transaction(async ({ connection }) => {
        const result = [];
        for (const file of files) {
            const Model = records[file.slice(0, -5)];
            const stream = createReadStream(join(directory, file));
            const lines = createInterface({ input: stream, crlfDelay: Infinity });
            let lineNumber = 0;
            let imported = 0;
            try {
                for await (const line of lines) {
                    lineNumber++;
                    if (!line.trim()) continue;
                    const record = fromExtendedJSON(JSON.parse(line));
                    if (!Model.schema.fields._id.type.isValid(record?._id)) throw new Error("Missing or invalid _id");
                    await Model.importRecord(record, connection);
                    imported++;
                }
            } catch (error) {
                throw new Error(`${file}, line ${lineNumber}: ${error.code || error.message}`);
            } finally {
                lines.close();
                stream.destroy();
            }
            result.push(`${file}: ${imported}`);
        }
        return result;
    });
    console.log(counts.join("\n"));
}

main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
}).finally(closePool);
