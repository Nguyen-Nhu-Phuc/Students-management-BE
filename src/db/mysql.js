const { AsyncLocalStorage } = require("node:async_hooks");

const workerDatabase = new AsyncLocalStorage();
let pool;

function getPool() {
    const request = workerDatabase.getStore();
    if (request) return request;
    if (pool) return pool;
    const uri = process.env.MYSQL_URL;
    if (!uri) throw new Error("MYSQL_URL is required");
    const url = new URL(uri);
    if (url.protocol !== "mysql:" || !url.hostname || url.pathname.length < 2) {
        throw new Error("MYSQL_URL must be a mysql:// URL with a database name");
    }
    const options = {
        host: url.hostname,
        port: Number(url.port || 3306),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        database: decodeURIComponent(url.pathname.slice(1)),
        connectionLimit: 10,
        timezone: "Z",
        charset: "utf8mb4",
    };
    if (process.env.MYSQL_TLS === "true") {
        options.ssl = { ca: process.env.MYSQL_CA_CERT, rejectUnauthorized: true };
    }
    pool = require("mysql2/promise").createPool(options);
    return pool;
}

function withWorkerDatabase(url, work) {
    const { connect } = require("@tidbcloud/serverless");
    const connection = connect({ url });
    const execute = async (client, sql, params) => [await client.execute(sql, params)];
    return workerDatabase.run({
        execute: (sql, params) => execute(connection, sql, params),
        getConnection() {
            let transaction;
            return {
                async beginTransaction() {
                    transaction = await connection.begin();
                },
                execute: (sql, params) => execute(transaction, sql, params),
                commit: () => transaction.commit(),
                rollback: () => transaction.rollback(),
                release() {},
                destroy() {},
            };
        },
    }, work);
}

async function closePool() {
    if (!pool) return;
    await pool.end();
    pool = undefined;
}

async function startSession() {
    const connection = await getPool().getConnection();
    let active = false;
    let released = false;
    return {
        connection,
        async startTransaction() {
            try {
                await connection.beginTransaction();
                active = true;
            } catch (error) {
                await this.endSession();
                throw error;
            }
        },
        async commitTransaction() {
            await connection.commit();
            active = false;
        },
        async abortTransaction() {
            if (!active) return;
            try {
                await connection.rollback();
            } catch (error) {
                connection.destroy();
                released = true;
                throw error;
            } finally {
                active = false;
            }
        },
        async endSession() {
            if (released) return;
            await this.abortTransaction();
            connection.release();
            released = true;
        },
        async withTransaction(work) {
            await this.startTransaction();
            try {
                const result = await work();
                await this.commitTransaction();
                return result;
            } catch (error) {
                await this.abortTransaction();
                throw error;
            }
        },
    };
}

async function transaction(work, session) {
    if (session) return work(session);
    const local = await startSession();
    try {
        return await local.withTransaction(() => work(local));
    } finally {
        await local.endSession();
    }
}

module.exports = { getPool, closePool, startSession, transaction, withWorkerDatabase };
