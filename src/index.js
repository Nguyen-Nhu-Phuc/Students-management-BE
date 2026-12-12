const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
require("dotenv").config();

const localize = require("./middleware/localize");
const connectDB = require("./utils/connectDB");
const { closePool } = require("./db/mysql");
const { jwtSecrets } = require("./utils/jwt");
const PORT = process.env.PORT || 3000;

const app = express();

// Middleware
app.use(cors());
app.use(morgan((tokens, req, res) => {
  const elapsed = tokens["response-time"](req, res);
  const size = tokens.res(req, res, "content-length") || "-";
  return `${req.method} ${req.originalUrl} ${tokens.status(req, res) || "-"} ${elapsed || "-"} ms - ${size}`;
}));
app.use(localize);
app.use(express.json());

// Routes
const userRoutes = require("./routes/User.routes");
const authRoutes = require("./routes/Auth.routes");
const assistantRoutes = require("./routes/Assistant.routes");
const classRoutes = require("./routes/Class.routes");
const teacherRoutes = require("./routes/Teacher.routes");
const studentRoutes = require("./routes/Student.routes");

const subjectRoutes = require("./routes/Subject.routes");
const gradeRoutes = require("./routes/Grade.routes");

const periodRoutes = require("./routes/Period.routes");
const timeTableRoutes = require("./routes/TimeTable.routes");
const departmentRoutes = require("./routes/Department.routes");
const settingRoutes = require("./routes/ScoreSetting.routes");
const conductRoutes = require("./routes/ConductSetting.routes");

// const friendRequest = require("./routes/friendRequest");
// const chatRoutes = require("./routes/chat");

app.use("/v1/api/users", userRoutes);
app.use("/v1/api/auth", authRoutes);
app.use("/v1/api/assistant", assistantRoutes);
app.use("/v1/api/class", classRoutes);
app.use("/v1/api/teacher", teacherRoutes);
app.use("/v1/api/student", studentRoutes);
app.use("/v1/api/subject", subjectRoutes);
app.use("/v1/api/period", periodRoutes);

app.use("/v1/api/grade", gradeRoutes);
app.use("/v1/api/timetable", timeTableRoutes);
app.use("/v1/api/department", departmentRoutes);
app.use("/v1/api/setting", settingRoutes);
app.use("/v1/api/conduct-setting", conductRoutes);

// app.use("/api/friends", friendRequest);
// app.use("/api/chat", chatRoutes);

app.get("/", (req, res) => {
  res.send(res.get("Content-Language")
    ? res.translate("Successfully connected!")
    : "Successfully connected!");
});

async function start() {
  jwtSecrets();
  await connectDB();
  const server = app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });

  const shutdown = () => server.close(async () => {
    await closePool();
  });
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  return server;
}

if (require.main === module) {
  start().catch(async (error) => {
    console.error("Startup failed:", error.code || error.message);
    await closePool();
    process.exitCode = 1;
  });
}

module.exports = { app, start };
