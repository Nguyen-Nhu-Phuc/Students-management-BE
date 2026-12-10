require("dotenv").config({ quiet: true });

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { records } = require("../src/db/records");
const { closePool, transaction } = require("../src/db/mysql");

const schoolYear = "2026-2027";
const levels = [6, 7, 8, 9];
const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const departments = {
    math: "Tổ Toán – Tin",
    languages: "Tổ Ngữ văn – Ngoại ngữ",
    natural: "Tổ Khoa học tự nhiên – Công nghệ",
    social: "Tổ Khoa học xã hội",
    arts: "Tổ Nghệ thuật – Giáo dục thể chất",
    activities: "Tổ Hoạt động giáo dục",
};
const subjects = [
    { code: "TOAN", name: "Toán", group: "math", periods: 4, graded: true, main: true },
    { code: "VAN", name: "Ngữ văn", group: "languages", periods: 4, graded: true, main: true },
    { code: "KHTN", name: "Khoa học tự nhiên", group: "natural", periods: 4, graded: true },
    { code: "ANH", name: "Tiếng Anh", group: "languages", periods: 3, graded: true, main: true },
    { code: "LSDL", name: "Lịch sử và Địa lí", group: "social", periods: 3, graded: true },
    { code: "HDTN", name: "Hoạt động trải nghiệm, hướng nghiệp", group: "activities", periods: 3 },
    { code: "GDTC", name: "Giáo dục thể chất", group: "arts", periods: 2 },
    { code: "NT", name: "Nghệ thuật", group: "arts", periods: 2 },
    { code: "CN", name: "Công nghệ", group: "natural", periods: 2, graded: true },
    { code: "TIN", name: "Tin học", group: "math", periods: 1, graded: true },
    { code: "GDCD", name: "Giáo dục công dân", group: "social", periods: 1, graded: true },
    { code: "GDDP", name: "Nội dung giáo dục của địa phương", group: "activities", periods: 1 },
];
const homeroomSubjects = ["TOAN", "VAN", "ANH", "KHTN"];
const familyNames = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Phan", "Vũ", "Đỗ", "Bùi", "Đặng"];
const middleNames = ["Minh", "Thanh", "Ngọc", "Gia", "Hải", "Khánh"];
const givenNames = ["An", "Anh", "Bình", "Chi", "Duy", "Giang", "Hà", "Khang", "Linh", "Mai", "Nam", "Vy"];
const assessments = [
    ["ORAL", "Thường xuyên", 1],
    ["45MIN", "Giữa kỳ", 2],
    ["FINAL", "Cuối kỳ", 3],
];
const conductLevels = [
    ["EXCELLENT", "Tốt"], ["GOOD", "Khá"], ["AVERAGE", "Đạt"], ["BELOW_AVERAGE", "Chưa đạt"],
];

function id(...parts) {
    return createHash("sha256").update(["seed-thcs-v1", schoolYear, ...parts].join(":")).digest("hex").slice(0, 24);
}

function fullName(index) {
    index = index * 197 % (familyNames.length * middleNames.length * givenNames.length);
    const family = familyNames[index % familyNames.length];
    const middle = middleNames[Math.floor(index / familyNames.length) % middleNames.length];
    const given = givenNames[Math.floor(index / (familyNames.length * middleNames.length)) % givenNames.length];
    return `${family} ${middle} ${given}`;
}

function buildWeek() {
    const week = days.map(() => []);
    for (const subject of subjects) {
        const selected = week.map((lessons, day) => ({ day, count: lessons.length }))
            .sort((a, b) => a.count - b.count || a.day - b.day).slice(0, subject.periods);
        selected.forEach(({ day }, index) => week[day].push({ subject, occurrence: index }));
    }
    return week;
}

function buildSchool(demoTeacher, demoStudent) {
    const teachers = new Map();
    for (const [index, subject] of subjects.entries()) {
        for (const cohort of [1, 2]) {
            const key = `${subject.code}-${cohort}`;
            const existing = key === "TOAN-1" ? demoTeacher : null;
            teachers.set(key, {
                _id: existing?._id ?? id("teacher", key),
                teacherCode: existing?.teacherCode ?? `THCS-GV-${key}`,
                fullName: existing?.fullName ?? fullName(index * 2 + cohort + 275),
                gender: existing?.gender ?? (cohort === 1 ? "Nam" : "Nữ"),
                educationLevel: "Đại học",
                workingYear: 5 + (index * 3 + cohort) % 21,
                subjectSpecialty: [id("subject", subject.code)],
                teachingClasses: [],
                timetable: [],
                departments: id("department", subject.group),
            });
        }
    }

    const week = buildWeek();
    const data = { grades: [], classes: [], timetables: [], periods: [], students: [] };
    for (const [levelIndex, level] of levels.entries()) {
        const gradeId = id("grade", level);
        const grade = {
            _id: gradeId, gradeName: `Khối ${level}`, gradeCode: String(level), schoolYear, classes: [], periods: [],
        };
        data.grades.push(grade);
        for (const subject of subjects) {
            const _id = id("period", level, subject.code);
            grade.periods.push(_id);
            data.periods.push({
                _id, grade: gradeId, subject: id("subject", subject.code),
                lessonCount: subject.code === "CN" && level < 8 ? 1 : subject.periods,
            });
        }

        for (const cohort of [1, 2]) {
            const className = `${level}A${cohort}`;
            const classId = id("class", className);
            const timetableId = id("timetable", className);
            const homeroom = teachers.get(`${homeroomSubjects[levelIndex]}-${cohort}`);
            homeroom.homeroomClass = classId;
            grade.classes.push(classId);
            const assignments = subjects.map(({ code }) => {
                const teacher = teachers.get(`${code}-${cohort}`);
                teacher.teachingClasses.push(classId);
                return { teacher: teacher._id, subjects: [id("subject", code)] };
            });
            const lessons = week.flatMap((day, dayIndex) => day.flatMap(({ subject, occurrence }, slot) => {
                if (subject.code === "CN" && level < 8 && occurrence === 1) return [];
                const teacher = teachers.get(`${subject.code}-${cohort}`);
                const lesson = {
                    dayOfWeek: days[dayIndex], lesson: (slot + levelIndex) % 6 + 1,
                    subjectId: id("subject", subject.code), teacherId: teacher._id,
                };
                teacher.timetable.push({
                    dayOfWeek: lesson.dayOfWeek, lesson: lesson.lesson, classId, subjectId: lesson.subjectId,
                });
                return [lesson];
            }).sort((a, b) => a.lesson - b.lesson));
            data.timetables.push({ _id: timetableId, classId, gradeId, timetable: lessons });
            const classroom = {
                _id: classId, className, schoolYear, grade: gradeId, homeroomTeacher: homeroom._id,
                teachers: assignments, students: [], timetable: lessons.map((lesson) => ({ ...lesson, idTimetable: timetableId })),
            };
            data.classes.push(classroom);

            for (let number = 1; number <= 30; number++) {
                const index = levelIndex * 60 + (cohort - 1) * 30 + number;
                const existing = index === 1 ? demoStudent : null;
                const _id = existing?._id ?? id("student", className, number);
                classroom.students.push(_id);
                data.students.push({
                    _id, studentCode: existing?.studentCode ?? `THCS-HS-${String(index).padStart(3, "0")}`,
                    fullName: existing?.fullName ?? fullName(index + 4),
                    gender: existing?.gender ?? (index % 2 ? "Nam" : "Nữ"),
                    dob: existing?.dob ?? new Date(Date.UTC(2021 - level, index % 12, index % 27 + 1)),
                    admissionYear: existing?.admissionYear ?? 2032 - level,
                    currentClass: classId,
                    conducts: [{ conduct: id("conduct", conductLevels[index % 20 === 0 ? 3 : index % 8 === 0 ? 2 : index % 3 === 0 ? 1 : 0][0]) }],
                    scores: subjects.filter((subject) => subject.graded).flatMap(({ code }, subjectIndex) =>
                        [["ORAL", 0], ["ORAL", 1], ["45MIN", 2], ["FINAL", 3]].map(([type, offset]) => ({
                            _id: id("score", className, number, code, offset),
                            subjectId: id("subject", code), scoreTypeId: id("assessment", type),
                            score: type === "FINAL" ? null : (50 + (index * 7 + subjectIndex * 13 + offset * 9) % 51) / 10,
                        }))
                    ),
                });
            }
        }
    }

    data.teachers = [...teachers.values()];
    data.subjects = subjects.map(({ code, name, group, main }) => ({
        _id: id("subject", code), subjectCode: `THCS-${code}`, subjectName: name,
        primarySubject: main ? 1 : 0, gradeLevels: levels, departmentID: id("department", group),
        periods: levels.map((level) => id("period", level, code)),
    }));
    data.departments = Object.entries(departments).map(([key, name]) => {
        const _id = id("department", key);
        const members = data.teachers.filter((teacher) => teacher.departments === _id).map((teacher) => teacher._id);
        return { _id, name, teachers: members, head: members[0], subjects: data.subjects.filter((subject) => subject.departmentID === _id).map((subject) => subject._id) };
    });
    data.scoretypes = assessments.map(([name, displayName, defaultCoefficient]) => ({
        _id: id("assessment", name), name, displayName, defaultCoefficient, semester: "HKI",
    }));
    data.conductsettings = conductLevels.map(([name, displayName]) => ({
        _id: id("conduct", name), name, displayName, semester: "HKI",
    }));
    return data;
}

function validateSchool(data) {
    assert.equal(data.grades.length, 4);
    assert.equal(data.classes.length, 8);
    assert.equal(data.teachers.length, 24);
    assert.equal(data.subjects.length, 12);
    const studentIds = data.classes.flatMap((classroom) => classroom.students);
    assert.equal(new Set(studentIds).size, 240);
    assert.equal(studentIds.length, data.students.length);
    const students = new Map(data.students.map((student) => [student._id, student]));
    const occupiedTeachers = new Set();
    for (const classroom of data.classes) {
        assert.equal(classroom.students.length, 30);
        assert.ok(classroom.students.every((id) => students.get(id).currentClass === classroom._id));
        const slots = new Set();
        const counts = new Map();
        for (const lesson of classroom.timetable) {
            const slot = `${lesson.dayOfWeek}:${lesson.lesson}`;
            const teacherSlot = `${lesson.teacherId}:${slot}`;
            assert.ok(!slots.has(slot) && !occupiedTeachers.has(teacherSlot), "Trùng tiết lớp hoặc giáo viên");
            slots.add(slot);
            occupiedTeachers.add(teacherSlot);
            counts.set(lesson.subjectId, (counts.get(lesson.subjectId) ?? 0) + 1);
        }
        for (const period of data.periods.filter(({ grade }) => grade === classroom.grade)) {
            assert.equal(counts.get(period.subject), period.lessonCount);
        }
    }
}

async function populateSchool(session, dryRun) {
    const gradeIds = levels.map((level) => id("grade", level));
    const previous = await records.grades.find({ _id: { $in: gradeIds } }).session(session).forUpdate();
    if (previous.length === levels.length) return "Đã seed THCS 2026–2027. Giữ nguyên dữ liệu hiện có.";
    if (previous.length) throw new Error("Dữ liệu seed THCS đã tồn tại một phần; cần kiểm tra trước khi chạy lại.");

    const accounts = await records.users.find({ username: { $in: ["demo_admin", "demo_teacher", "demo_student"] } }).session(session);
    for (const role of ["admin", "teacher", "student"]) {
        assert.equal(accounts.find(({ username }) => username === `demo_${role}`)?.role, role, `Thiếu tài khoản demo_${role}`);
    }
    const demoTeacher = await records.teachers.findById(accounts.find(({ role }) => role === "teacher").linkedId).session(session).forUpdate();
    const demoStudent = await records.students.findById(accounts.find(({ role }) => role === "student").linkedId).session(session).forUpdate();
    assert.ok(demoTeacher && demoStudent, "Tài khoản demo phải có hồ sơ giáo viên và học sinh.");
    assert.ok(!demoTeacher.homeroomClass && !demoTeacher.departments && !demoTeacher.subjectSpecialty.length &&
        !demoTeacher.teachingClasses.length && !demoTeacher.timetable.length &&
        !demoStudent.currentClass && !demoStudent.scores.length && !demoStudent.conducts.length,
    "Hồ sơ demo đã có phân công, lớp hoặc dữ liệu học tập; dừng để giữ nguyên dữ liệu.");

    const data = buildSchool(demoTeacher, demoStudent);
    validateSchool(data);
    const matchingClasses = await records.classes.find({
        schoolYear, className: { $in: data.classes.map(({ className }) => className) },
    }).session(session);
    assert.equal(matchingClasses.length, 0, "Có lớp trùng tên trong cùng năm học.");
    for (const [key, field] of [
        ["grades", "gradeName"], ["subjects", "subjectCode"], ["departments", "name"],
        ["teachers", "teacherCode"], ["students", "studentCode"],
    ]) {
        const rows = data[key].filter((row) => row._id !== demoTeacher._id && row._id !== demoStudent._id);
        const conflicts = await records[key].find({ [field]: { $in: rows.map((row) => row[field]) } }).session(session);
        assert.equal(conflicts.length, 0, `Dữ liệu hiện có trùng ${field} trong ${key}`);
    }

    for (const key of ["scoretypes", "conductsettings"]) {
        const conflicts = await records[key].find({ semester: "HKI", name: { $in: data[key].map(({ name }) => name) } }).session(session);
        assert.equal(conflicts.length, 0, `Dữ liệu hiện có trùng cấu hình HKI trong ${key}`);
    }

    if (!dryRun) {
        for (const [table, rows] of Object.entries(data)) {
            await records[table].create(rows.filter((row) => row._id !== demoTeacher._id && row._id !== demoStudent._id), { session });
        }
        const teacher = data.teachers.find((row) => row._id === demoTeacher._id);
        const student = data.students.find((row) => row._id === demoStudent._id);
        Object.assign(demoTeacher, teacher);
        Object.assign(demoStudent, student);
        await demoTeacher.save({ session });
        await demoStudent.save({ session });
    }
    return `${dryRun ? "Đã kiểm tra" : "Đã thêm"} dữ liệu THCS ${schoolYear}: ` +
        Object.entries(data).map(([key, rows]) => `${key}=${rows.length}`).join(", ");
}

async function main() {
    const args = process.argv.slice(2);
    assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--dry-run"),
        "Cách dùng: npm run seed:thcs -- [--dry-run]");
    const target = new URL(process.env.MYSQL_URL);
    assert.ok(["localhost", "127.0.0.1"].includes(target.hostname) && ["/schools", "/schools_test"].includes(target.pathname),
        "Seed chỉ chạy trên MySQL cục bộ với database schools hoặc schools_test.");
    console.log(await transaction((session) => populateSchool(session, args.includes("--dry-run"))));
}

main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
}).finally(closePool);
