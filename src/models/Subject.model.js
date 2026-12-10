// models/Subject.js
const mysql = require("../db/model");
const { Schema } = mysql;

const SubjectSchema = new Schema(
  {
    subjectName: { type: String, required: true },
    subjectCode: { type: String, unique: true, required: true },
    primarySubject: { type: Number, default: 0, required: true },
    grade: { type: Schema.Types.ObjectId, ref: "Grade" },
    description: { type: String },
    gradeLevels: [{ type: Number }],
    departmentID: { type: Schema.Types.ObjectId, ref: "Department", default: null },
    periods: [{ type: Schema.Types.ObjectId, ref: "Period", default: null }],
  },
  { timestamps: true }
);

module.exports = mysql.model("Subject", SubjectSchema);
