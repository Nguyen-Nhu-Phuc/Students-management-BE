const { randomBytes } = require("node:crypto");

let processId;
let counter;

function newId() {
    if (!processId) {
        processId = randomBytes(5);
        counter = randomBytes(3).readUIntBE(0, 3);
    }
    const bytes = Buffer.alloc(12);
    bytes.writeUInt32BE(Math.floor(Date.now() / 1000), 0);
    processId.copy(bytes, 4);
    counter = (counter + 1) % 0x1000000;
    bytes.writeUIntBE(counter, 9, 3);
    return bytes.toString("hex");
}

function ObjectId(value = newId()) {
    const id = value?._id ?? value;
    if (!ObjectId.isValid(id)) throw new Error("Invalid record ID");
    return id.toLowerCase();
}
ObjectId.isValid = (value) => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

function field(definition) {
    if (Array.isArray(definition)) return { items: field(definition[0]) };
    if (typeof definition === "function") return { type: definition };
    if (Object.hasOwn(definition, "type") || Object.hasOwn(definition, "fields") || Object.hasOwn(definition, "items")) return definition;
    return { fields: definition };
}

class Schema {
    constructor(fields, { timestamps = false } = {}) {
        this.fields = { _id: { type: ObjectId, required: true }, ...fields };
        if (timestamps) Object.assign(this.fields, { createdAt: Date, updatedAt: Date });
        this.indexes = [];
        this.timestamps = timestamps;
    }

    index(columns, { unique = false } = {}) {
        this.indexes.push({ columns: Object.keys(columns), unique });
    }
}
Schema.Types = { ObjectId };

function cast(value, definition, path, validate = true) {
    const spec = field(definition);
    if (value == null && spec.items) return [];
    if (value === undefined) {
        value = spec.default;
    }
    if (value == null) {
        if (validate && spec.required) throw new Error(`${path} is required`);
        return value;
    }
    if (spec.items) {
        if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
        return value.map((item) => cast(item, spec.items, path, validate));
    }
    if (spec.fields) {
        if (typeof value !== "object") {
            if (path === "studyHistory") value = { classId: value };
            else if (path === "conducts") value = { conduct: value };
            else throw new Error(`${path} must be an object`);
        }
        return {
            _id: ObjectId(value._id),
            ...castFields(value, spec.fields, validate, path),
        };
    }
    if (spec.type === ObjectId) value = ObjectId(value);
    if (spec.type === String) {
        if (typeof value === "object") throw new Error(`${path} must be a string`);
        value = String(value);
        if (spec.trim) value = value.trim();
    }
    if (spec.type === Number) {
        value = Number(value);
        if (!Number.isFinite(value)) throw new Error(`${path} must be a number`);
    }
    if (spec.type === Date) {
        value = new Date(value);
        if (Number.isNaN(value.getTime())) throw new Error(`${path} must be a date`);
    }
    if (validate && (
        (spec.required && value === "") ||
        (spec.enum && !spec.enum.includes(value)) ||
        (spec.min !== undefined && value < spec.min)
    )) throw new Error(`Invalid value for ${path}`);
    return value;
}

function castFields(values, fields, validate = true, prefix = "") {
    const result = {};
    for (const [key, definition] of Object.entries(fields)) {
        const path = prefix ? `${prefix}.${key}` : key;
        const value = cast(values[key], definition, path, validate);
        if (value !== undefined) result[key] = value;
    }
    return result;
}

function identifier(name) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error("Invalid SQL identifier");
    return "`" + name + "`";
}

function tableDDL(table, schema) {
    const columns = Object.entries(schema.fields).map(([name, definition]) => {
        const spec = field(definition);
        let type = "TEXT";
        if (spec.items || spec.fields) type = "JSON";
        if (spec.type === ObjectId) type = "CHAR(24) CHARACTER SET ascii COLLATE ascii_bin";
        if (spec.type === Number) type = "DOUBLE";
        if (spec.type === Date) type = "DATETIME(3)";
        if (spec.type === String && spec.unique) type = spec.sqlType ?? "VARCHAR(512)";
        const constraints = [];
        if (spec.required || spec.items || name === "createdAt" || name === "updatedAt") constraints.push("NOT NULL");
        if (name === "_id") constraints.push("PRIMARY KEY");
        if (spec.unique) constraints.push("UNIQUE");
        return [identifier(name), type, ...constraints].join(" ");
    });
    const indexes = [...schema.indexes];
    for (const [name, definition] of Object.entries(schema.fields)) {
        const spec = field(definition);
        if (name !== "_id" && spec.type === ObjectId && !indexes.some((index) => index.columns[0] === name)) {
            indexes.push({ columns: [name] });
        }
    }
    for (const { columns: keys, unique } of indexes) {
        columns.push(`${unique ? "UNIQUE " : ""}KEY (${keys.map(identifier).join(", ")})`);
    }
    return `CREATE TABLE IF NOT EXISTS ${identifier(table)} (${columns.join(", ")}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`;
}

module.exports = { Schema, ObjectId, field, castFields, identifier, tableDDL };
