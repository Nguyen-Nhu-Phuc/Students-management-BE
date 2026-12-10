const { isDeepStrictEqual } = require("node:util");
const { getPool, startSession, transaction } = require("./mysql");
const { Schema, ObjectId, field, castFields, identifier, tableDDL } = require("./schema");
const { compileFilter } = require("./filters");

const models = new Map();
const state = new WeakMap();
const tableNames = {
    Class: "classes", ConductSetting: "conduct_settings", Department: "departments",
    Grade: "grades", Material: "materials", Period: "periods", ScoreType: "score_types",
    Student: "students", Subject: "subjects", Teacher: "teachers", Timetable: "timetables",
    TokenBlacklist: "token_blacklist", Users: "users",
};

function encode(value, spec) {
    if (value == null) return null;
    if (spec.items || spec.fields) return JSON.stringify(value);
    return value;
}

function decode(fields, row) {
    const values = {};
    for (const [key, definition] of Object.entries(fields)) {
        const spec = field(definition);
        const value = row[key];
        if (value === null && spec.default !== null && spec.type !== ObjectId) continue;
        values[key] = value;
    }
    return values;
}

function project(values, selection) {
    if (!selection) return { ...values };
    const keys = (Array.isArray(selection) ? selection : selection.split(/\s+/)).filter(Boolean);
    const includes = keys.filter((key) => !key.startsWith("-"));
    const excludes = new Set(keys.filter((key) => key.startsWith("-")).map((key) => key.slice(1)));
    if (includes.length && !excludes.has("_id")) includes.push("_id");
    return Object.fromEntries(Object.entries(values).filter(([key]) =>
        (!includes.length || includes.includes(key)) && !excludes.has(key)
    ));
}

function populateOptions(path, select) {
    if (Array.isArray(path)) return path.flatMap((value) => populateOptions(value));
    if (typeof path === "string") return path.split(/\s+/).filter(Boolean).map((key) => ({ path: key, select }));
    return [path];
}

function referenceTargets(documents, fields, parts) {
    const [name, ...rest] = parts;
    if (!Object.hasOwn(fields, name)) return [];
    const spec = field(fields[name]);
    if (!rest.length) {
        const reference = spec.items || spec;
        return documents.filter((doc) => doc?.[name] != null).map((doc) => ({
            doc, name, many: Boolean(spec.items), modelName: reference.ref || doc[reference.refPath],
        }));
    }
    const embedded = spec.items || spec;
    if (!embedded.fields) return [];
    return referenceTargets(documents.flatMap((doc) => doc?.[name] ?? []), embedded.fields, rest);
}

const idOf = (value) => value?._id ?? value;

function mergePopulate(options) {
    const merged = new Map();
    for (const option of options) {
        const previous = merged.get(option.path);
        if (!previous) {
            merged.set(option.path, option);
            continue;
        }
        const nested = [previous.populate, option.populate].filter(Boolean).flatMap((value) => populateOptions(value));
        merged.set(option.path, { ...previous, ...option, populate: nested.length ? nested : undefined });
    }
    return merged.values();
}

async function populateDocuments(documents, fields, options, session) {
    for (const option of mergePopulate(options)) {
        const parts = option.path.split(".");
        if (option.populate && parts.length === 1 && Object.hasOwn(fields, option.path)) {
            const spec = field(fields[option.path]);
            const embedded = spec.items || spec;
            if (embedded.fields) {
                const children = documents.flatMap((doc) => doc[option.path] ?? []);
                await populateDocuments(children, embedded.fields, populateOptions(option.populate), session);
                continue;
            }
        }
        const targets = referenceTargets(documents, fields, parts);
        const groups = new Map();
        for (const target of targets) {
            const modelName = option.model || target.modelName;
            if (!models.has(modelName)) continue;
            if (!groups.has(modelName)) groups.set(modelName, []);
            groups.get(modelName).push(target);
        }
        for (const [modelName, group] of groups) {
            const ids = [...new Set(group.flatMap(({ doc, name }) => doc[name]).map(idOf).filter(ObjectId.isValid))];
            if (!ids.length) continue;
            const Model = models.get(modelName);
            const lookup = Model.find({ ...option.match, _id: { $in: ids } }).session(session).select(option.select);
            if (option.populate) lookup.populate(option.populate);
            const byId = new Map((await lookup).map((doc) => [doc._id, doc]));
            for (const { doc, name, many } of group) {
                doc[name] = many
                    ? doc[name].map((value) => byId.get(idOf(value))).filter(Boolean)
                    : byId.get(idOf(doc[name])) ?? null;
            }
        }
    }
}

function copy(value) {
    return JSON.parse(JSON.stringify(value));
}

function snapshot(document) {
    const meta = state.get(document);
    meta.visible = copy(document);
}

function applyUpdate(values, update) {
    for (const [key, value] of Object.entries(update)) {
        if (key === "$set") Object.assign(values, value);
        else if (key === "$unset") {
            for (const name of Object.keys(value)) values[name] = null;
        } else if (key === "$addToSet") {
            for (const [name, item] of Object.entries(value)) {
                const entries = values[name] || [];
                const added = item?.$each ?? [item];
                values[name] = [...new Set([...entries, ...added])];
            }
        } else if (key === "$pull") {
            for (const [name, item] of Object.entries(value)) {
                values[name] = (values[name] || []).filter((entry) => {
                    if (item && typeof item === "object") {
                        return !Object.entries(item).every(([key, value]) => String(entry[key]) === String(value));
                    }
                    return String(entry) !== String(item);
                });
            }
        } else if (!key.startsWith("$")) values[key] = value;
        else throw new Error(`Unsupported update operation: ${key}`);
    }
}

class Query {
    constructor(model, filter, single = false, mutation) {
        Object.assign(this, { model, filter, single, mutation, options: [], offset: 0, size: 0 });
    }
    select(selection) { this.selection = selection; return this; }
    populate(path, select) { this.options.push(...populateOptions(path, select)); return this; }
    session(session) { this.activeSession = session; return this; }
    forUpdate() { this.lock = true; return this; }
    skip(offset) { this.offset = offset; return this; }
    limit(size) { this.size = size; return this; }
    sort(order) { this.order = order; return this; }
    lean() { this.plain = true; return this; }
    then(resolve, reject) {
        this.result ??= this.execute();
        return this.result.then(resolve, reject);
    }
    async execute() {
        const { model, activeSession } = this;
        if (this.lock && !activeSession) throw new Error("Row locks require a transaction");
        const rows = this.mutation ? await this.mutation(activeSession) : await model.read(this.filter, this, this.lock);
        const documents = rows.map((row) => model.hydrate(row, this.selection, activeSession));
        await populateDocuments(documents, model.schema.fields, this.options, activeSession);
        documents.forEach(snapshot);
        const result = this.plain ? documents.map((doc) => ({ ...doc })) : documents;
        return this.single ? result[0] ?? null : result;
    }
}

function model(name, schema) {
    const table = identifier(tableNames[name]);
    const fields = schema.fields;
    const columns = Object.keys(fields);

    class Model {
        constructor(values = {}) {
            Object.assign(this, castFields({ ...values, _id: values._id ?? ObjectId() }, fields, false));
        }
        static schema = schema;

        static hydrate(row, selection, session) {
            const document = Object.assign(Object.create(Model.prototype), project(row, selection));
            state.set(document, { raw: copy(row), session });
            snapshot(document);
            return document;
        }
        static async initialize() {
            await getPool().query(tableDDL(tableNames[name], schema));
        }
        static async read(filter, { activeSession, single, size = 0, offset = 0, order }, lock = false) {
            const { sql, params } = compileFilter(filter, fields);
            const sort = Object.entries(order ?? {}).map(([key, direction]) => {
                if (!Object.hasOwn(fields, key)) throw new Error(`Unknown sort field: ${key}`);
                return `${identifier(key)} ${direction === -1 ? "DESC" : "ASC"}`;
            });
            if (!Object.hasOwn(order ?? {}, "_id")) sort.push("`_id` ASC");
            if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 0) {
                throw new Error("Invalid pagination");
            }
            const limit = single ? " LIMIT 1" : size || offset ? ` LIMIT ${size || "18446744073709551615"} OFFSET ${offset}` : "";
            const db = activeSession?.connection ?? getPool();
            const [rows] = await db.execute(
                `SELECT * FROM ${table} WHERE ${sql} ORDER BY ${sort.join(", ")}${limit}${lock ? " FOR UPDATE" : ""}`,
                params
            );
            return rows.map((row) => decode(fields, row));
        }
        static find(filter = {}) { return new Query(Model, filter); }
        static findOne(filter) { return new Query(Model, filter, true); }
        static findById(id) { return Model.findOne({ _id: id ?? null }); }
        static async countDocuments(filter = {}) {
            const { sql, params } = compileFilter(filter, fields);
            const [[{ total }]] = await getPool().execute(`SELECT COUNT(*) AS total FROM ${table} WHERE ${sql}`, params);
            return Number(total);
        }
        static async insert(values, db) {
            await db.execute(
                `INSERT INTO ${table} (${columns.map(identifier).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
                columns.map((key) => encode(values[key], field(fields[key])))
            );
        }
        static async write(id, values, db) {
            const keys = Object.keys(values).filter((key) => key !== "_id" && Object.hasOwn(fields, key));
            if (!keys.length) return;
            await db.execute(
                `UPDATE ${table} SET ${keys.map((key) => `${identifier(key)} = ?`).join(", ")} WHERE \`_id\` = ?`,
                [...keys.map((key) => encode(values[key], field(fields[key]))), id]
            );
        }
        static async create(values, { session } = {}) {
            if (!Array.isArray(values)) return new Model(values).save({ session });
            return transaction(async (activeSession) => {
                const result = [];
                for (const value of values) result.push(await new Model(value).save({ session: activeSession }));
                return result;
            }, session);
        }
        static async change(filter, update, options, single, activeSession) {
            return transaction(async (session) => {
                const rows = await Model.read(filter, { activeSession: session, single }, true);
                if (!rows.length && options.upsert) {
                    return [await Model.create({ ...filter, ...update }, { session })];
                }
                const after = [];
                let modifiedCount = 0;
                for (const row of rows) {
                    const next = structuredClone(row);
                    applyUpdate(next, update);
                    next._id = row._id;
                    if (!isDeepStrictEqual(next, row)) {
                        if (schema.timestamps) next.updatedAt = new Date();
                        const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
                            Object.hasOwn(fields, key) && !isDeepStrictEqual(value, row[key])
                        ));
                        const specs = Object.fromEntries(Object.keys(changed).map((key) => [key, fields[key]]));
                        const normalized = castFields(changed, specs, Boolean(options.runValidators));
                        await Model.write(row._id, normalized, session.connection);
                        Object.assign(next, normalized);
                        modifiedCount++;
                    }
                    after.push(next);
                }
                return { rows: options.new ? after : rows, modifiedCount, matchedCount: rows.length };
            }, activeSession);
        }
        static findOneAndUpdate(filter, update, options = {}) {
            return new Query(Model, filter, true, async (session) => {
                const result = await Model.change(filter, update, options, true, session);
                return result.rows ?? result;
            }).session(options.session);
        }
        static findByIdAndUpdate(id, update, options) {
            return Model.findOneAndUpdate({ _id: id ?? null }, update, options);
        }
        static updateOne(filter, update, options = {}) {
            return Model.change(filter, update, options, true, options.session);
        }
        static updateMany(filter, update, options = {}) {
            return Model.change(filter, update, options, false, options.session);
        }
        static async findByIdAndDelete(id) {
            return transaction(async (session) => {
                const [row] = await Model.read({ _id: id ?? null }, { single: true, activeSession: session }, true);
                if (!row) return null;
                await session.connection.execute(`DELETE FROM ${table} WHERE \`_id\` = ?`, [row._id]);
                return Model.hydrate(row);
            });
        }
        async deleteOne() {
            return Model.findByIdAndDelete(state.get(this)?.raw._id ?? this._id);
        }
        async save({ session } = {}) {
            const meta = state.get(this);
            const now = new Date();
            if (!meta) {
                const values = castFields({
                    ...this,
                    ...(schema.timestamps ? { createdAt: now, updatedAt: now } : {}),
                }, fields);
                await Model.insert(values, session?.connection ?? getPool());
                Object.assign(this, values);
                state.set(this, { raw: copy(values) });
                snapshot(this);
                return this;
            }
            if (this._id !== meta.raw._id) throw new Error("Record ID is immutable");
            const changed = columns.filter((key) =>
                key !== "_id" && !isDeepStrictEqual(copy({ value: this[key] }).value, meta.visible[key])
            );
            if (!changed.length) return this;
            return transaction(async (activeSession) => {
                const [current] = await Model.read({ _id: meta.raw._id }, { activeSession, single: true }, true);
                if (!current) throw new Error("Record no longer exists");
                const raw = copy(current);
                for (const key of changed) {
                    if (!isDeepStrictEqual(raw[key] ?? null, meta.raw[key] ?? null)) {
                        throw new Error(`Concurrent update to ${key}. Reload and retry.`);
                    }
                }
                const specs = Object.fromEntries(changed.map((key) => [key, fields[key]]));
                const pending = Object.fromEntries(changed.map((key) => [key, this[key] ?? null]));
                const values = castFields(pending, specs);
                if (schema.timestamps) values.updatedAt = now;
                await Model.write(meta.raw._id, values, activeSession.connection);
                Object.assign(this, values);
                Object.assign(meta.raw, copy(values));
                snapshot(this);
                return this;
            }, session ?? meta.session);
        }
        async populate(path, select) {
            const meta = state.get(this);
            await populateDocuments([this], fields, populateOptions(path, select), meta?.session);
            if (meta) snapshot(this);
            return this;
        }
        static async importRecord(record, connection) {
            const values = castFields(record, fields, false);
            if (schema.timestamps) {
                values.createdAt ??= new Date();
                values.updatedAt ??= values.createdAt;
            }
            const [existing] = await Model.read({ _id: values._id }, { activeSession: { connection }, single: true }, true);
            if (existing) {
                const snapshot = Object.fromEntries(columns.map((key) => [key, values[key] ?? null]));
                await Model.write(values._id, snapshot, connection);
            } else {
                await Model.insert(values, connection);
            }
        }
    }

    models.set(name, Model);
    return Model;
}

module.exports = { Schema, Types: { ObjectId }, model, models, startSession };
