const express = require("express");
const { authorizeRoles, verifyToken } = require("../middleware/auth");
const { QUICK_RANGES, classifyQuestion, lookupTimetable } = require("../services/Assistant.service");

const router = express.Router();

router.post("/timetable", verifyToken, authorizeRoles("student", "teacher"), async (req, res) => {
  const { question, range } = req.body ?? {};
  const text = typeof question === "string" ? question.trim() : "";
  const fromShortcut = question === undefined && QUICK_RANGES.includes(range);
  const fromQuestion = range === undefined && text.length > 0 && text.length <= 300;
  if (!fromShortcut && !fromQuestion) {
    return res.status(400).json({ code: "invalid_request" });
  }

  res.set("Cache-Control", "no-store");
  const intent = fromShortcut ? { scope: range } : await classifyQuestion(text);
  if (!intent) return res.status(503).json({ code: "assistant_unavailable" });
  if (intent.scope === "unsupported") return res.json({ code: "unsupported" });

  try {
    return res.json(await lookupTimetable(req.user, intent));
  } catch (error) {
    console.error("Assistant timetable lookup failed", error.code || error.name);
    return res.status(500).json({ code: "timetable_error" });
  }
});

module.exports = router;
