const studentService = require("./Student.service");
const teacherService = require("./Teacher.service");

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const QUICK_RANGES = ["today", "tomorrow", "week"];
const INTENTS = [...QUICK_RANGES, ...DAYS, "unsupported"];
const INTENT_SCHEMA = {
  type: "object",
  properties: { intent: { type: "string", enum: INTENTS } },
  required: ["intent"],
  additionalProperties: false,
};
const EXAMPLES = [
  ["Em học gì hôm nay?", "today"],
  ["ngay mai em hoc mon gi", "tomorrow"],
  ["Tuần này tôi dạy lớp nào?", "week"],
  ["lich day thu sau", "Friday"],
  ["Lịch học thứ năm của em", "Thursday"],
  ["Which classes do I teach on Tuesday?", "Tuesday"],
  ["What periods do I have tomorrow?", "tomorrow"],
  ["What is my math grade?", "unsupported"],
  ["Lịch học của bạn An", "unsupported"],
];

const SCHOOL_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const DAY_MS = 86_400_000;
let classifying = false;

async function classifyQuestion(question) {
  if (classifying) return null;
  classifying = true;
  try {
    const baseUrl = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
    const response = await fetch(new URL("/api/chat", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL || "qwen3:4b",
        stream: false,
        think: false,
        format: INTENT_SCHEMA,
        options: { temperature: 0, num_predict: 100 },
        messages: [
          {
            role: "system",
            content: [
              "Classify a Vietnamese (including unaccented text) or English question about the student's own classes or the teacher's own teaching assignments.",
              'Return an object with a single "intent" field.',
              "Use today for hôm nay, tomorrow for ngày mai or mai, and week for tuần này or a regular weekly timetable.",
              "Use the English day name for a named weekday: thứ 2 Monday, thứ 3 Tuesday, thứ 4 Wednesday, thứ 5 Thursday, thứ 6 Friday, thứ 7 Saturday, chủ nhật Sunday.",
              "Use unsupported for another person's schedule, grades, other dates, requests to change data, or unclear questions.",
            ].join("\n"),
          },
          ...EXAMPLES.flatMap(([example, intent]) => [
            { role: "user", content: example },
            { role: "assistant", content: JSON.stringify({ intent }) },
          ]),
          { role: "user", content: question },
        ],
      }),
    });
    if (!response.ok) return null;

    const body = await response.json();
    const { intent } = JSON.parse(body.message.content);
    if (!INTENTS.includes(intent)) return null;
    return DAYS.includes(intent)
      ? { scope: "weekday", weekday: intent }
      : { scope: intent, weekday: null };
  } catch {
    return null;
  } finally {
    classifying = false;
  }
}

function schoolDateRange(intent, now = new Date()) {
  // Use UTC as a calendar coordinate after converting the instant to the school's local date.
  const parts = Object.fromEntries(SCHOOL_DATE.formatToParts(now).map(({ type, value }) => [type, value]));
  const today = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const currentDay = new Date(today).getUTCDay();
  let firstDay = today;
  let days = 1;

  if (intent.scope === "week") {
    firstDay -= ((currentDay + 6) % 7) * DAY_MS;
    days = 7;
  } else if (intent.scope === "tomorrow") {
    firstDay += DAY_MS;
  } else if (intent.scope === "weekday") {
    firstDay += ((DAYS.indexOf(intent.weekday) - currentDay + 7) % 7) * DAY_MS;
  }

  return Array.from({ length: days }, (_, index) => {
    const date = new Date(firstDay + index * DAY_MS);
    return { date: date.toISOString().slice(0, 10), weekday: DAYS[date.getUTCDay()] };
  });
}

async function getPersonalSchedule(user) {
  if (user.role === "teacher") {
    const account = await teacherService.getOneTeacherRoleTeacher(user.id);
    const teacher = account.linkedId;
    if (!teacher || typeof teacher !== "object") return null;
    return teacher.timetable ?? [];
  }

  try {
    const { timetable } = await studentService.getMySchedule(user.id);
    return timetable;
  } catch (error) {
    if (error.code === "STUDENT_NOT_LINKED" || error.code === "STUDENT_NO_CLASS") return null;
    throw error;
  }
}

async function lookupTimetable(user, intent) {
  const dates = schoolDateRange(intent);
  const range = { startDate: dates[0].date, endDate: dates.at(-1).date };
  const timetable = await getPersonalSchedule(user);
  if (!timetable) return { code: "no_schedule", range, lessons: [] };

  const lessons = dates.flatMap(({ date, weekday }) => timetable
    .filter((slot) => slot.dayOfWeek === weekday && Number.isInteger(slot.lesson) && slot.lesson > 0)
    .sort((left, right) => left.lesson - right.lesson)
    .map((slot) => ({
      date,
      period: slot.lesson,
      subject: slot.subjectId?.subjectName ?? null,
      className: slot.classId?.className ?? null,
      teacher: slot.teacherId?.fullName ?? null,
    })));

  return { code: lessons.length ? "ok" : "empty", range, lessons };
}

module.exports = { QUICK_RANGES, classifyQuestion, lookupTimetable, schoolDateRange };
