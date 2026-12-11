const express = require("express");
const { authorizeRoles, verifyToken } = require("../middleware/auth");
const { QUICK_RANGES, classifyQuestion, lookupTimetable } = require("../services/Assistant.service");

const router = express.Router();

function assistantHandler({ chat }) {
  return async (req, res) => {
    const { question, range } = req.body ?? {};
    const text = typeof question === "string" ? question.trim() : "";
    const fromShortcut = question === undefined && QUICK_RANGES.includes(range);
    const fromQuestion = range === undefined && text.length > 0 && text.length <= (chat ? 2000 : 300);
    if (!fromShortcut && !fromQuestion) {
      return res.status(400).json({ code: "invalid_request" });
    }

    res.set("Cache-Control", "no-store");
    const intent = fromShortcut ? { scope: range } : await classifyQuestion(text, { chat, role: req.user.role });
    if (!intent) return res.status(503).json({ code: "assistant_unavailable" });
    if (intent.scope === "unsupported") {
      return res.json(chat ? { code: "answer", message: intent.answer } : { code: "unsupported" });
    }

    try {
      return res.json(await lookupTimetable(req.user, intent));
    } catch (error) {
      console.error("Assistant timetable lookup failed", error.code || error.name);
      return res.status(500).json({ code: "timetable_error" });
    }
  };
}

const allowedRoles = authorizeRoles("student", "teacher");
router.post("/timetable", verifyToken, allowedRoles, assistantHandler({ chat: false }));
router.post("/chat", verifyToken, allowedRoles, assistantHandler({ chat: true }));

module.exports = router;
