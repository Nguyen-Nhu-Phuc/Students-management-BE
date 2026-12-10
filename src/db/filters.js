const { field, identifier, ObjectId } = require("./schema");

function compileFilter(filter, fields) {
    const params = [];
    let alias = 0;
    function bind(value) {
        params.push(value);
        return "?";
    }

    function group(query, available, column) {
        return Object.entries(query).map(([key, value]) => {
            if (key === "$or" || key === "$nor") {
                const alternatives = value.map((item) => `(${group(item, available, column)})`);
                return `${key === "$nor" ? "NOT " : ""}(${alternatives.join(" OR ") || "FALSE"})`;
            }
            if (!Object.hasOwn(available, key)) throw new Error(`Unknown filter field: ${key}`);
            return condition(column(key), field(available[key]), value);
        }).join(" AND ") || "TRUE";
    }

    function condition(expression, spec, value, json = false) {
        const scalar = json ? `JSON_UNQUOTE(${expression})` : expression;
        const isNull = json
            ? `(${expression} IS NULL OR JSON_TYPE(${expression}) = 'NULL')`
            : `(${expression} IS NULL)`;
        function equal(expected) {
            if (expected == null) return isNull;
            if (typeof expected === "object") throw new Error("Invalid filter value");
            if (spec.items) {
                const item = spec.items.type === ObjectId ? ObjectId(expected) : expected;
                return `COALESCE(JSON_CONTAINS(${expression}, ${bind(JSON.stringify(item))}), FALSE)`;
            }
            if (spec.type === ObjectId) {
                if (!ObjectId.isValid(expected)) return "FALSE";
                expected = ObjectId(expected);
            }
            return `(${scalar} <=> ${bind(expected)})`;
        }
        if (value instanceof RegExp) {
            return `COALESCE(REGEXP_LIKE(${scalar}, ${bind(value.source)}, '${value.ignoreCase ? "i" : "c"}'), FALSE)`;
        }
        if (value === null || typeof value !== "object" || value instanceof Date) return equal(value);
        if (Array.isArray(value) || !Object.keys(value).length) throw new Error("Invalid filter");
        return Object.entries(value).map(([operation, operand]) => {
            if (operation === "$in") return `(${operand.map(equal).join(" OR ") || "FALSE"})`;
            if (operation === "$ne") return `NOT (${equal(operand)})`;
            if (operation === "$exists") return operand ? `NOT ${isNull}` : isNull;
            if (operation === "$gt" && operand instanceof Date) return `COALESCE(${scalar} > ${bind(operand)}, FALSE)`;
            if (operation === "$elemMatch" && spec.items) {
                const name = `item${++alias}`;
                const item = `JSON_EXTRACT(${expression}, CONCAT('$[', ${name}.position - 1, ']'))`;
                const predicate = spec.items.fields
                    ? group(operand, spec.items.fields, (key) => `JSON_EXTRACT(${item}, '$."${key}"')`)
                    : condition(item, spec.items, operand, true);
                return `EXISTS (SELECT 1 FROM JSON_TABLE(${expression}, '$[*]' COLUMNS (position FOR ORDINALITY)) AS ${name} WHERE ${predicate})`;
            }
            throw new Error(`Unsupported filter operation: ${operation}`);
        }).join(" AND ");
    }

    return { sql: group(filter, fields, identifier), params };
}

module.exports = { compileFilter };
