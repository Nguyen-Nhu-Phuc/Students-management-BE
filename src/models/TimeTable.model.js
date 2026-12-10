const mysql = require("../db/model");

const timetableSchema = new mysql.Schema(
    {
        classId: {
            type: mysql.Schema.Types.ObjectId,
            ref: "Class",
            required: true,
        },
        gradeId: {
            type: mysql.Schema.Types.ObjectId,
            ref: "Grade",
            required: true,
        },
        timetable: [
            {
                dayOfWeek: {
                    type: String,
                    enum: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
                    required: true,
                },
                lesson: { type: Number, required: true },
                subjectId: {
                    type: mysql.Schema.Types.ObjectId,
                    ref: "Subject",
                    required: true,
                },
                teacherId: {
                    type: mysql.Schema.Types.ObjectId,
                    ref: "Teacher",
                    required: true,
                },
            },
        ],
    },
    { timestamps: true }
);

timetableSchema.index({ classId: 1 }, { unique: true });

module.exports = mysql.model("Timetable", timetableSchema);
