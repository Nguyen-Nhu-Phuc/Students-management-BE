// routes/Class.routes.js
const express = require("express");
const router = express.Router();

const {
  handleGetAllStudent,
  getOneStudentController,
  moveUpToGradeController,
  editStudentController,
  handleGetNumberStudent,
  getStudentAllNotInClassController,
  removeStudentFromClassController,
  exportStudentTemplateController,
  importStudentsFromExcelController,
  inputScoreForStudentController,
  inputScoresForMultipleStudentsController,
  addScoreColumnForStudentController,
  removeScoreColumnForStudentController,
  addScoreColumnForAllStudentsInClassController,
  addConductForStudentController,
  getMyGradesController,
  getMyScheduleController,
  getMyClassController,
} = require("../controllers/Student.controller");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { authorizeClass, authorizeStudent } = require("../middleware/schoolAccess");
const { uploadExcel } = require("../middleware/uploadMiddleware");

router.post(
  "/",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeClass("class", (req) => req.body?.classId),
  handleGetAllStudent
);

router.get(
  "/count",
  verifyToken,
  authorizeRoles("admin"),
  handleGetNumberStudent
);

// Routes cho học sinh xem thông tin của mình (phải đặt trước /:id)
router.get(
  "/my-grades",
  verifyToken,
  authorizeRoles("student"),
  getMyGradesController
);

router.get(
  "/my-schedule",
  verifyToken,
  authorizeRoles("student"),
  getMyScheduleController
);

router.get(
  "/my-class",
  verifyToken,
  authorizeRoles("student"),
  getMyClassController
);

router.get(
  "/:id/full",
  verifyToken,
  authorizeRoles("admin", "teacher", "student"),
  authorizeStudent("profile", (req) => [{ studentId: req.params.id }]),
  getOneStudentController
);

router.get(
  "/:id",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeStudent("profile", (req) => [{ studentId: req.params.id }]),
  getOneStudentController
);
router.post(
  "/move-student",
  verifyToken,
  authorizeRoles("admin"),
  moveUpToGradeController
);

router.patch(
  "/edit-student/:id",
  verifyToken,
  authorizeRoles("admin"),
  editStudentController
);

router.post(
  "/no-class/all",
  verifyToken,
  authorizeRoles("admin"),
  getStudentAllNotInClassController
);

router.post(
  "/remove-from-class",
  verifyToken,
  authorizeRoles("admin"),
  removeStudentFromClassController
);

// Export Excel template
router.get(
  "/export/template",
  verifyToken,
  authorizeRoles("admin"),
  exportStudentTemplateController
);

// Import students from Excel
router.post(
  "/import/excel",
  verifyToken,
  authorizeRoles("admin"),
  uploadExcel.single("file"),
  importStudentsFromExcelController
);

// Nhập điểm cho một học sinh
router.patch(
  "/input-score/:studentId/:scoreId",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeStudent("subject", (req) => [req.params]),
  inputScoreForStudentController
);

// Nhập điểm cho nhiều học sinh cùng lúc
router.post(
  "/input-scores-multiple",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeStudent("subject", (req) => req.body?.scores),
  inputScoresForMultipleStudentsController
);

// Thêm cột điểm cho học sinh
router.post(
  "/add-score-column",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeStudent("subject", (req) => [{ studentId: req.body?.studentId, subjectId: req.body?.subjectId }]),
  addScoreColumnForStudentController
);

// Xóa cột điểm của học sinh
router.delete(
  "/remove-score-column/:studentId/:scoreId",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeStudent("subject", (req) => [req.params]),
  removeScoreColumnForStudentController
);

// Thêm cột điểm đồng loạt cho tất cả học sinh trong lớp
router.post(
  "/add-score-column-for-class",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeClass("subject", (req) => req.body?.classId, (req) => req.body?.subjectId),
  addScoreColumnForAllStudentsInClassController
);

// Thêm conduct cho học sinh
router.post(
  "/conduct/:id",
  verifyToken,
  authorizeRoles("admin", "teacher"),
  authorizeStudent("homeroom", (req) => [{ studentId: req.params.id }]),
  addConductForStudentController
);

module.exports = router;
