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
const CHAT_SCHEMA = {
  ...INTENT_SCHEMA,
  properties: { ...INTENT_SCHEMA.properties, answer: { type: "string" } },
  required: ["intent", "answer"],
};
const EXAMPLES = [
  ["Em học gì hôm nay?", "today"],
  ["ngay mai em hoc mon gi", "tomorrow"],
  ["Tuần này tôi dạy lớp nào?", "week"],
  ["lich day thu sau", "Friday"],
  ["Hôm nay tôi có tiết dạy nào không?", "today"],
  ["Cho tôi xem lịch dạy của mình", "week"],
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
let processing = false;

async function classifyQuestion(question, { chat = false, role } = {}) {
  if (processing) return null;
  processing = true;
  try {
    const baseUrl = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
    const response = await fetch(new URL("/api/chat", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(chat ? 55_000 : 20_000),
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL || "qwen3:4b",
        stream: false,
        think: false,
        format: chat ? CHAT_SCHEMA : INTENT_SCHEMA,
        options: { temperature: 0, num_predict: chat ? 1000 : 100 },
        messages: [
          {
            role: "system",
            content: [
              "Classify a Vietnamese (including unaccented text) or English question about the student's own classes or the teacher's own teaching assignments.",
              ...(role === "teacher" ? [
                "The authenticated user is a teacher. The application can retrieve this teacher's own teaching timetable. Treat requests for their teaching schedule, assigned classes, or teaching periods as timetable lookups when the date range is supported, including short phrases such as lich day hom nay. Select the intent so the application can check the actual records.",
              ] : role === "student" ? [
                "The authenticated user is a student. The application can retrieve this student's own class timetable.",
              ] : []),
              ...(chat ? [
                "You are a school learning assistant. Answer in the user's language. Explain concepts, work through exercises step by step, and help with study plans or teaching materials.",
                "Return intent and answer. For a request to retrieve the signed-in user's actual timetable in a supported range, select its intent and leave answer empty.",
                'For all other requests use "unsupported" as the intent and put a helpful plain-text reply in answer. Answer general questions even when they mention classes, weekdays, or study schedules.',
                "You have no access to private grades, assignments, attendance, or other people's records. Never invent these details or claim to change records. For an unsupported timetable date, explain the available ranges.",
              ] : ['Return an object with a single "intent" field.']),
              "Use today for hôm nay, tomorrow for ngày mai or mai, and week for tuần này or a timetable request without an explicit date.",
              "Use the English day name for a named weekday: thứ 2 Monday, thứ 3 Tuesday, thứ 4 Wednesday, thứ 5 Thursday, thứ 6 Friday, thứ 7 Saturday, chủ nhật Sunday.",
              "For timetable lookups, use unsupported when the question asks for another person’s schedule, an unsupported date, or a change to the timetable.",
            ].join("\n"),
          },
          ...EXAMPLES.flatMap(([example, intent]) => [
            { role: "user", content: example },
            { role: "assistant", content: JSON.stringify(chat ? {
              intent,
              answer: intent !== "unsupported" ? "" : example.startsWith("What")
                ? "Open your gradebook to see your recorded math grade."
                : "Mình chỉ có thể tra cứu thời khóa biểu của tài khoản bạn đang đăng nhập.",
            } : { intent }) },
          ]),
          { role: "user", content: question },
        ],
      }),
    });
    if (!response.ok) return null;

    const body = await response.json();
    const { intent, answer } = JSON.parse(body.message.content);
    if (!INTENTS.includes(intent)) return null;
    if (chat && intent === "unsupported") {
      const message = typeof answer === "string" ? answer.trim() : "";
      return message ? { scope: "unsupported", answer: message } : null;
    }
    return DAYS.includes(intent)
      ? { scope: "weekday", weekday: intent }
      : { scope: intent, weekday: null };
  } catch {
    return null;
  } finally {
    processing = false;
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
