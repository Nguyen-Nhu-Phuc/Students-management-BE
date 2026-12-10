// models/Department.js
const mysql = require("../db/model");
const { Schema } = mysql;

const DepartmentSchema = new Schema(
    {
        name: { type: String, required: true },
        description: { type: String },
        head: { type: Schema.Types.ObjectId, ref: "Teacher" }, // trưởng bộ môn
        teachers: [{ type: Schema.Types.ObjectId, ref: "Teacher" }],
        subjects: [{ type: Schema.Types.ObjectId, ref: "Subject" }]
    },
    { timestamps: true }
);

module.exports = mysql.model("Department", DepartmentSchema);
