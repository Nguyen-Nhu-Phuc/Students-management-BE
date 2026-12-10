const Class = require("../models/Class.model");
const Student = require("../models/Student.model");
const { Types: { ObjectId } } = require("../db/model");

const sameId = (left, right) =>
  ObjectId.isValid(left) && ObjectId.isValid(right) && left.toLowerCase() === right.toLowerCase();

const deny = (res) => res.status(403).json({ message: "Bạn không có quyền truy cập dữ liệu này" });
const invalid = (res) => res.status(400).json({ message: "Thiếu ID hoặc ID không hợp lệ" });

function teacherCanAccess(classroom, teacherId, scope, subjectId) {
  if (!classroom || !ObjectId.isValid(teacherId)) return false;
  const isHomeroom = sameId(classroom.homeroomTeacher, teacherId);
  if (scope === "homeroom") return isHomeroom;
  if (scope === "class" && isHomeroom) return true;
  return classroom.teachers.some(({ teacher, subjects }) =>
    sameId(teacher, teacherId) && (scope === "class" || subjects.some((id) => sameId(id, subjectId)))
  );
}

function authorizeClass(scope, getClassId, getSubjectId) {
  return async (req, res, next) => {
    if (req.user.role === "admin") return next();
    if (req.user.role !== "teacher") return deny(res);
    const classId = getClassId(req);
    const subjectId = getSubjectId?.(req);
    if (!ObjectId.isValid(classId) || (scope === "subject" && !ObjectId.isValid(subjectId))) return invalid(res);
    const classroom = await Class.findById(classId).select("homeroomTeacher teachers");
    if (!teacherCanAccess(classroom, req.user.linkedId, scope, subjectId)) return deny(res);
    next();
  };
}

function authorizeStudent(scope, getTargets) {
  return async (req, res, next) => {
    if (req.user.role === "admin") return next();
    const targets = getTargets(req);
    if (!Array.isArray(targets) || !targets.length || targets.some((target) => {
      if (!ObjectId.isValid(target?.studentId)) return true;
      return scope === "subject" && !ObjectId.isValid(target.scoreId ?? target.subjectId);
    })) return invalid(res);

    if (req.user.role === "student" && scope === "profile") {
      return sameId(req.user.linkedId, targets[0].studentId) ? next() : deny(res);
    }
    if (req.user.role !== "teacher" || !ObjectId.isValid(req.user.linkedId)) return deny(res);

    const studentIds = [...new Set(targets.map(({ studentId }) => ObjectId(studentId)))];
    const students = await Student.find({ _id: { $in: studentIds } })
      .select(scope === "subject" ? "currentClass scores" : "currentClass");
    const studentsById = new Map(students.map((student) => [student._id, student]));
    const classIds = [...new Set(students.map(({ currentClass }) => currentClass).filter(ObjectId.isValid))];
    const classrooms = await Class.find({ _id: { $in: classIds } }).select("homeroomTeacher teachers");
    const classesById = new Map(classrooms.map((classroom) => [classroom._id, classroom]));

    for (const { studentId, scoreId, subjectId } of targets) {
      const student = studentsById.get(ObjectId(studentId));
      const classroom = classesById.get(student?.currentClass);
      const scoreSubject = scoreId
        ? student?.scores.find((score) => sameId(score._id, scoreId))?.subjectId
        : subjectId;
      const classScope = scope === "profile" ? "homeroom" : scope;
      if (!teacherCanAccess(classroom, req.user.linkedId, classScope, scoreSubject)) return deny(res);
      if (scope === "subject") res.locals.scoreSubjectId = scoreSubject;
    }
    next();
  };
}

function authorizeAccount(req, res, next) {
  if (req.user.role === "admin" || sameId(req.user.id, req.params.id)) return next();
  return deny(res);
}

module.exports = { authorizeAccount, authorizeClass, authorizeStudent };
