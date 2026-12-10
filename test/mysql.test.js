const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { promisify } = require("node:util");
const { records } = require("../src/db/records");
const { compileFilter } = require("../src/db/filters");
const { ObjectId } = require("../src/db/schema");
const { getPool, closePool, transaction } = require("../src/db/mysql");

test("embedded records keep their fields, reference IDs and generated IDs", () => {
    const classId = ObjectId();
    const student = new records.students({
        studentCode: "HS001",
        fullName: "Học sinh mẫu",
        gender: "Nam",
        currentClass: { _id: classId, className: "10A" },
        scores: [{ subjectId: ObjectId(), score: "8.5" }],
        studyHistory: [classId],
    });
    assert.equal(student.currentClass, classId);
    assert.equal(student.scores[0].score, 8.5);
    assert.ok(ObjectId.isValid(student.scores[0]._id));
    assert.equal(student.studyHistory[0].classId, classId);
});

test("query values are bound separately from SQL", () => {
    const value = "O'Neil";
    const query = compileFilter({ fullName: new RegExp(value, "i") }, records.students.schema.fields);
    assert.match(query.sql, /REGEXP_LIKE\(`fullName`, \?, 'i'\)/);
    assert.deepEqual(query.params, [value]);
});

test("JWT verification rejects expired tokens and unexpected issuer, audience or token type", (t) => {
    const oldAccess = process.env.ACCESS_TOKEN_SECRET;
    const oldRefresh = process.env.REFRESH_TOKEN_SECRET;
    const accessSecret = randomUUID();
    process.env.ACCESS_TOKEN_SECRET = accessSecret;
    process.env.REFRESH_TOKEN_SECRET = randomUUID();
    t.after(() => {
        if (oldAccess === undefined) delete process.env.ACCESS_TOKEN_SECRET;
        else process.env.ACCESS_TOKEN_SECRET = oldAccess;
        if (oldRefresh === undefined) delete process.env.REFRESH_TOKEN_SECRET;
        else process.env.REFRESH_TOKEN_SECRET = oldRefresh;
    });
    const jwt = require("jsonwebtoken");
    const { issueTokens, verifyAccessToken } = require("../src/utils/jwt");
    const { accessToken } = issueTokens({ _id: ObjectId(), role: "admin", username: "fixture" });
    const claims = verifyAccessToken(accessToken);
    for (const changes of [
        { exp: claims.iat - 1 },
        { iss: "unexpected-issuer" },
        { aud: "unexpected-audience" },
        { tokenUse: "refresh" },
        { exp: undefined },
    ]) {
        const payload = { ...claims, ...changes };
        if (payload.exp === undefined) delete payload.exp;
        const invalidToken = jwt.sign(payload, accessSecret);
        assert.throws(() => verifyAccessToken(invalidToken));
    }
});

test("MySQL integration covers registration, relations, nested filters, writes and rollback", {
    skip: !process.env.MYSQL_TEST_URL,
}, async (t) => {
    process.env.MYSQL_URL = process.env.MYSQL_TEST_URL;
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
    process.env.REFRESH_TOKEN_SECRET = randomUUID();
    const { app } = require("../src/index");
    const connectDB = require("../src/utils/connectDB");
    const { register, login, refreshAccessToken } = require("../src/services/Users.services");
    const { verifyAccessToken, verifyRefreshToken } = require("../src/utils/jwt");
    const { inputScoreForStudent, moveUpToGradeService, getMyGrades, importStudentsFromExcel } = require("../src/services/Student.service");
    const suffix = randomUUID();
    const created = [];
    t.after(async () => {
        try {
            for (const [Model, id] of created.reverse()) await Model.findByIdAndDelete(id);
        } finally {
            await closePool();
        }
    });
    await connectDB();

    async function create(Model, values) {
        const row = await Model.create(values);
        created.push([Model, row._id]);
        return row;
    }

    const source = await create(records.classes, { className: "10A", schoolYear: "2025-2026" });
    const grade = await create(records.grades, { gradeName: suffix, schoolYear: "2026-2027" });
    const subject = await create(records.subjects, { subjectName: "Toán", subjectCode: suffix });
    const teacher = await create(records.teachers, { teacherCode: suffix, fullName: "Giáo viên", gender: "Nữ" });
    const destination = await create(records.classes, {
        className: "11A", schoolYear: "2026-2027", grade: grade._id,
        teachers: [{ teacher: teacher._id, subjects: [subject._id] }],
    });
    const account = await register({
        username: suffix, password: "example-test-password", role: "student",
        profileData: {
            studentCode: suffix, fullName: "Nguyễn Văn An", gender: "Nam", currentClass: source._id,
            scores: [{ subjectId: subject._id, score: null }],
        },
    });
    created.push([records.students, account.user.linkedId], [records.users, account.user._id]);

    const credentials = await login({ username: suffix, password: "example-test-password" });
    assert.equal(credentials.user._id, account.user._id);
    const refreshAttempts = await Promise.allSettled([
        refreshAccessToken(credentials.refreshToken),
        refreshAccessToken(credentials.refreshToken),
    ]);
    const successful = refreshAttempts.filter(({ status }) => status === "fulfilled");
    assert.equal(successful.length, 1);
    const rotated = successful[0].value;
    assert.notEqual(rotated.refreshToken, credentials.refreshToken);
    const originalRefreshClaims = verifyRefreshToken(credentials.refreshToken);
    const rotatedRefreshClaims = verifyRefreshToken(rotated.refreshToken);
    assert.equal(rotatedRefreshClaims.exp, originalRefreshClaims.exp);
    assert.equal(rotatedRefreshClaims.sid, originalRefreshClaims.sid);
    assert.notEqual(rotatedRefreshClaims.jti, originalRefreshClaims.jti);
    const access = verifyAccessToken(rotated.accessToken);
    assert.equal(access.exp - access.iat, 900);
    assert.throws(() => verifyAccessToken(rotated.refreshToken));
    assert.throws(() => verifyRefreshToken(rotated.accessToken));
    const stored = await records.users.findById(account.user._id);
    assert.match(stored.refreshToken, /^[a-f0-9-]{36}:[a-f0-9]{64}$/);
    assert.notEqual(stored.refreshToken, rotated.refreshToken);
    const userFilter = compileFilter({ _id: account.user._id }, records.users.schema.fields);
    const [[lookup]] = await getPool().execute(
        `EXPLAIN SELECT * FROM users WHERE ${userFilter.sql} ORDER BY _id LIMIT 1 FOR UPDATE`, userFilter.params
    );
    assert.equal(lookup.key, "PRIMARY");
    await assert.rejects(
        records.users.create({ username: suffix, password: "duplicate", role: "student" }),
        { code: "ER_DUP_ENTRY" }
    );
    const student = await records.students.findOne({ fullName: /văn an/i, studentCode: suffix });
    assert.equal(student._id, account.user.linkedId);

    await records.classes.updateOne({ _id: source._id }, { $addToSet: { students: student._id } });
    await moveUpToGradeService({ arrayStudent: [student._id], newClass: destination._id });
    const updated = await records.students.findById(student._id)
        .populate("currentClass", "className").populate("scores.subjectId", "subjectName");
    assert.equal(updated.currentClass._id, destination._id);
    assert.equal(updated.studyHistory[0].classId, source._id);
    assert.equal(updated.scores[0].subjectId.subjectName, "Toán");
    assert.deepEqual((await records.classes.findById(source._id)).students, []);
    const scoreId = updated.scores[0]._id;
    await inputScoreForStudent(student._id, scoreId, 8.5);
    const grades = await getMyGrades(account.user._id);
    assert.equal(grades.scores[0].score, 8.5);
    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, "listening");
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/api/student/my-grades`, {
        headers: { authorization: `Bearer ${credentials.accessToken}` },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.scores[0].score, 8.5);

    const unassigned = await records.classes.find({
        _id: { $in: [source._id, destination._id] },
        $nor: [{ teachers: { $elemMatch: { subjects: { $elemMatch: { $in: [subject._id] } } } } }],
    });
    assert.deepEqual(unassigned.map((doc) => doc._id), [source._id]);

    await create(records.periods, { grade: grade._id, subject: subject._id, lessonCount: 1 });
    const { generateTimetableForClass } = require("../src/services/TimeTable.service");
    const generated = await generateTimetableForClass(destination._id, false);
    assert.equal(generated.totalPeriods, 1);
    const timetable = await records.timetables.findOne({ classId: destination._id });
    created.push([records.timetables, timetable._id]);
    const [lesson] = timetable.timetable;
    assert.equal((await records.timetables.findOne({
        timetable: { $elemMatch: { dayOfWeek: lesson.dayOfWeek, lesson: lesson.lesson, teacherId: teacher._id } },
    }))._id, timetable._id);
    assert.equal((await records.classes.findById(destination._id)).timetable[0].idTimetable, timetable._id);
    assert.equal((await records.teachers.findById(teacher._id)).timetable[0].classId, destination._id);

    await assert.rejects(transaction(async (session) => {
        await records.classes.updateOne({ _id: source._id }, { $set: { className: "Rollback" } }, { session });
        throw new Error("rollback");
    }), /rollback/);
    assert.equal((await records.classes.findById(source._id)).className, "10A");

    const url = `http://127.0.0.1:${server.address().port}/v1/api`;
    const refreshResponse = await fetch(`${url}/users/refresh-token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken: rotated.refreshToken }),
    });
    assert.equal(refreshResponse.status, 200);
    assert.equal(refreshResponse.headers.get("cache-control"), "no-store");
    const replay = await fetch(`${url}/users/refresh-token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken: rotated.refreshToken }),
    });
    assert.equal(replay.status, 401);
    const nextTokens = await refreshResponse.json();
    assert.ok(nextTokens.refreshToken);
    await assert.rejects(refreshAccessToken(rotated.refreshToken), /Invalid refresh token/);

    const loggedOut = await fetch(`${url}/users/logout`, {
        method: "POST", headers: { authorization: `Bearer ${nextTokens.accessToken}` },
    });
    assert.equal(loggedOut.status, 200);
    await assert.rejects(refreshAccessToken(nextTokens.refreshToken), /Invalid refresh token/);
    for (const accessToken of [credentials.accessToken, rotated.accessToken, nextTokens.accessToken]) {
        const revoked = await fetch(`${url}/student/my-grades`, {
            headers: { authorization: `Bearer ${accessToken}` },
        });
        assert.equal(revoked.status, 401);
    }
    const sessionAfterLogout = await login({ username: suffix, password: "example-test-password" });
    const { changePassword, resetPassword } = require("../src/services/Auth.service");
    await changePassword({
        userId: account.user._id, oldPassword: "example-test-password", newPassword: "example-changed-password",
    });
    await assert.rejects(refreshAccessToken(sessionAfterLogout.refreshToken), /Invalid refresh token/);
    const afterChange = await fetch(`${url}/student/my-grades`, {
        headers: { authorization: `Bearer ${sessionAfterLogout.accessToken}` },
    });
    assert.equal(afterChange.status, 401);
    const sessionAfterChange = await login({ username: suffix, password: "example-changed-password" });
    await resetPassword({ userId: account.user._id, newPassword: "example-reset-password" });
    await assert.rejects(refreshAccessToken(sessionAfterChange.refreshToken), /Invalid refresh token/);
    const afterReset = await fetch(`${url}/student/my-grades`, {
        headers: { authorization: `Bearer ${sessionAfterChange.accessToken}` },
    });
    assert.equal(afterReset.status, 401);

    const directory = await mkdtemp(join(tmpdir(), "schools-import-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const importedId = ObjectId();
    const exportPath = join(directory, "students.json");
    await writeFile(exportPath, JSON.stringify({
        _id: { $oid: importedId },
        studentCode: `mongo-${suffix}`,
        fullName: "Học sinh từ MongoDB",
        gender: "Nữ",
        currentClass: { $oid: destination._id },
        scores: [{ _id: { $oid: scoreId }, subjectId: { $oid: subject._id }, score: { $numberDouble: "9.5" } }],
        createdAt: { $date: "2020-01-01T00:00:00.000Z" },
    }) + "\n");
    const run = promisify(execFile);
    await run(process.execPath, ["scripts/import-mysql.js", directory]);
    created.push([records.students, importedId]);
    await records.students.updateOne({ _id: importedId }, { email: "old@example.test" });
    await run(process.execPath, ["scripts/import-mysql.js", directory]);
    const imported = await records.students.findById(importedId);
    assert.equal(imported.currentClass, destination._id);
    assert.equal(imported.scores[0]._id, scoreId);
    assert.equal(imported.scores[0].score, 9.5);
    assert.equal(imported.email, undefined);
    assert.equal(imported.createdAt.toISOString(), "2020-01-01T00:00:00.000Z");

    await writeFile(exportPath, [
        JSON.stringify({ ...imported, fullName: "Tên từ bản xuất lỗi" }),
        JSON.stringify({ _id: { $oid: "invalid-id" } }),
    ].join("\n"));
    await assert.rejects(run(process.execPath, ["scripts/import-mysql.js", directory]), /line 2/);
    assert.equal((await records.students.findById(importedId)).fullName, imported.fullName);

    const { Workbook } = require("exceljs");
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet("Students Template");
    const excelUser = "excel" + suffix.replaceAll("-", "");
    sheet.addRow(["Username", "Password", "Student code", "Full name", "DOB", "Gender"]);
    sheet.addRow([excelUser, "example-test-password", excelUser, "Học sinh Excel", null, "Nữ"]);
    const workbookPath = join(directory, "students.xlsx");
    await workbook.xlsx.writeFile(workbookPath);
    const excel = await importStudentsFromExcel(workbookPath);
    assert.equal(excel.imported, 1);
    created.push([records.students, excel.students[0]._id]);
    const excelAccount = await records.users.findOne({ username: excelUser });
    created.push([records.users, excelAccount._id]);
    assert.equal(excelAccount.linkedId, excel.students[0]._id);

    const invalidAccountCode = "rollback-" + suffix;
    await assert.rejects(register({
        username: "x".repeat(513), password: "example-test-password", role: "student",
        profileData: { studentCode: invalidAccountCode, fullName: "Học sinh rollback", gender: "Nữ" },
    }));
    const orphan = await records.students.findOne({ studentCode: invalidAccountCode });
    if (orphan) created.push([records.students, orphan._id]);
    assert.equal(orphan, null);

    const record = await records.students.findById(importedId);
    record._id = student._id;
    record.fullName = "Không lưu thay đổi ID";
    await assert.rejects(record.save(), /immutable/);
    assert.equal((await records.students.findById(student._id)).fullName, student.fullName);
    assert.equal((await records.students.findById(importedId)).fullName, imported.fullName);

    const [[{ total }]] = await getPool().query("SELECT COUNT(*) AS total FROM students");
    assert.ok(total >= 1);
});

test("HTTP routes enforce account, student, class and subject permissions", {
    skip: !process.env.MYSQL_TEST_URL,
}, async (t) => {
    process.env.MYSQL_URL = process.env.MYSQL_TEST_URL;
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
    process.env.REFRESH_TOKEN_SECRET = randomUUID();
    const { app } = require("../src/index");
    const connectDB = require("../src/utils/connectDB");
    const { issueTokens } = require("../src/utils/jwt");
    const { login } = require("../src/services/Users.services");
    const suffix = randomUUID();
    const created = [];
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        try {
            for (const [Model, id] of created.reverse()) await Model.findByIdAndDelete(id);
        } finally {
            await closePool();
        }
    });
    await once(server, "listening");
    await connectDB();

    async function create(Model, values) {
        const record = await Model.create(values);
        created.push([Model, record._id]);
        return record;
    }

    async function request(path, { token, method = "GET", body } = {}) {
        return fetch(`http://127.0.0.1:${server.address().port}/v1/api${path}`, {
            method,
            headers: {
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...(body ? { "content-type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
    }

    const username = `admin-${suffix}`;
    const password = "example-bootstrap-test-password";
    const bootstrap = promisify((callback) => {
        const processHandle = execFile(process.execPath, ["scripts/create-admin.js", username], callback);
        processHandle.stdin.end(password + "\n");
    });
    await bootstrap();
    const { user: admin, accessToken: adminToken } = await login({ username, password });
    created.push([records.users, admin._id]);
    assert.equal((await request("/users/register-admin", { method: "POST" })).status, 404);
    assert.equal((await request("/users/register", { method: "POST" })).status, 401);

    const subject = await create(records.subjects, { subjectCode: `a-${suffix}`, subjectName: "Toán" });
    const otherSubject = await create(records.subjects, { subjectCode: `b-${suffix}`, subjectName: "Lý" });
    const teacher = await create(records.teachers, { teacherCode: `a-${suffix}`, gender: "Nam", fullName: "GV Toán" });
    const homeroom = await create(records.teachers, { teacherCode: `b-${suffix}`, gender: "Nữ", fullName: "GV Chủ nhiệm" });
    const classroom = await create(records.classes, {
        className: "10A", schoolYear: "2026-2027", homeroomTeacher: homeroom._id,
        teachers: [{ teacher: teacher._id, subjects: [subject._id] }],
    });
    const otherClass = await create(records.classes, { className: "10B", schoolYear: "2026-2027" });
    const student = await create(records.students, {
        studentCode: `a-${suffix}`, fullName: "Học sinh A", gender: "Nam", currentClass: classroom._id,
        scores: [{ subjectId: subject._id, score: 6 }, { subjectId: otherSubject._id, score: 7 }],
    });
    const otherStudent = await create(records.students, {
        studentCode: `b-${suffix}`, fullName: "Học sinh B", gender: "Nữ", currentClass: otherClass._id,
    });
    await records.classes.updateOne({ _id: classroom._id }, {
        $set: { students: [student._id, otherStudent._id] },
    });
    const registration = await request("/users/register", {
        token: adminToken, method: "POST",
        body: { username: `api-${suffix}`, password, role: "admin" },
    });
    assert.equal(registration.status, 201);
    created.push([records.users, (await registration.json()).user.id]);

    async function createAccount(role, linkedId, name) {
        const account = await create(records.users, { username: `${name}-${suffix}`, password: "fixture", role, linkedId });
        const { accessToken, record } = issueTokens(account);
        account.refreshToken = record;
        await account.save();
        return { account, token: accessToken };
    }

    const pupil = await createAccount("student", student._id, "pupil");
    const instructor = await createAccount("teacher", teacher._id, "instructor");
    const classTeacher = await createAccount("teacher", homeroom._id, "homeroom");
    const [score, otherScore] = student.scores;

    assert.equal((await request(`/users/${pupil.account._id}`, pupil)).status, 200);
    assert.equal((await request(`/users/${admin._id}`, pupil)).status, 403);
    assert.equal((await request(`/users/${pupil.account._id}`, { token: adminToken })).status, 200);
    assert.equal((await request(`/student/${student._id}/full`, pupil)).status, 200);
    assert.equal((await request(`/student/${otherStudent._id}/full`, pupil)).status, 403);
    assert.equal((await request("/student", { ...pupil, method: "POST", body: {} })).status, 403);
    assert.equal((await request(`/student/${student._id}/full`, instructor)).status, 403);
    assert.equal((await request(`/student/${student._id}/full`, classTeacher)).status, 200);
    assert.equal((await request(`/class/${otherClass._id}/students`, classTeacher)).status, 403);
    assert.equal((await request(`/class/${classroom._id}/students`, instructor)).status, 403);

    const roster = await request("/student", {
        ...instructor, method: "POST", body: { classId: classroom._id },
    });
    assert.equal(roster.status, 200);
    const { data } = await roster.json();
    assert.deepEqual(data.map(({ _id }) => _id), [student._id]);
    assert.equal(data[0].scores, undefined);

    const patchScore = (id, value) => request(`/student/input-score/${student._id}/${id}`, {
        ...instructor, method: "PATCH", body: { score: value },
    });
    assert.equal((await patchScore(otherScore._id, 9)).status, 403);
    const scored = await patchScore(score._id, 8);
    assert.equal(scored.status, 200);
    assert.deepEqual((await scored.json()).student.scores.map(({ _id }) => _id), [score._id]);
    const mixedBatch = await request("/student/input-scores-multiple", {
        ...instructor, method: "POST", body: {
            scores: [{ studentId: student._id, scoreId: score._id, score: 9 },
                { studentId: student._id, scoreId: otherScore._id, score: 10 }],
        },
    });
    assert.equal(mixedBatch.status, 403);
    assert.deepEqual((await records.students.findById(student._id)).scores.map((item) => item.score), [8, 7]);

    const scoreType = await create(records.scoretypes, {
        name: "ORAL", displayName: "Điểm miệng", defaultCoefficient: 1, semester: "HKI",
    });
    const addColumns = (path, subjectId) => request(path, {
        ...instructor, method: "POST",
        body: { studentId: student._id, classId: classroom._id, subjectId, scoreTypeId: scoreType._id },
    });
    assert.equal((await addColumns("/student/add-score-column", otherSubject._id)).status, 403);
    const added = await addColumns("/student/add-score-column", subject._id);
    assert.equal(added.status, 200);
    const column = await added.json();
    assert.equal(column.student.scores.length, 2);
    const removeColumn = (id) => request(`/student/remove-score-column/${student._id}/${id}`, {
        ...instructor, method: "DELETE",
    });
    assert.equal((await removeColumn(otherScore._id)).status, 403);
    assert.equal((await removeColumn(column.scoreId)).status, 200);
    const addedToClass = await addColumns("/student/add-score-column-for-class", subject._id);
    assert.equal(addedToClass.status, 200);
    assert.equal((await addedToClass.json()).successful, 1);
    assert.deepEqual((await records.students.findById(otherStudent._id)).scores, []);

    const conduct = await create(records.conductsettings, { name: "GOOD", displayName: "Tốt", semester: "HKI" });
    const writeConduct = (identity) => request(`/student/conduct/${student._id}`, {
        ...identity, method: "POST", body: { conductId: conduct._id },
    });
    assert.equal((await writeConduct(instructor)).status, 403);
    assert.equal((await writeConduct(classTeacher)).status, 200);

    const readSubject = (subjectId) => request("/class/students-scores", {
        ...instructor, method: "POST", body: { classId: classroom._id, subjectId },
    });
    assert.equal((await readSubject(otherSubject._id)).status, 403);
    const subjectRoster = await readSubject(subject._id);
    assert.equal(subjectRoster.status, 200);
    assert.deepEqual((await subjectRoster.json()).data.students.map(({ studentId }) => studentId), [student._id]);
    assert.equal((await request("/setting/score-type/sync", {
        ...instructor, method: "POST", body: { classId: classroom._id, subjectId: otherSubject._id },
    })).status, 403);

    await records.users.updateOne({ _id: admin._id }, { role: "student" });
    assert.equal((await request(`/users/${pupil.account._id}`, { token: adminToken })).status, 403);
    await records.users.findByIdAndDelete(pupil.account._id);
    assert.equal((await request("/student/my-grades", pupil)).status, 401);
});
