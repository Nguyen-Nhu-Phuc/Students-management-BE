const { models } = require("./model");

const records = {
    classes: require("../models/Class.model"),
    conductsettings: require("../models/ConductSetting"),
    departments: require("../models/Department.model"),
    grades: require("../models/Grade.model"),
    materials: require("../models/Material.model"),
    periods: require("../models/Period.model"),
    scoretypes: require("../models/ScoreSetting.model"),
    students: require("../models/Student.model"),
    subjects: require("../models/Subject.model"),
    teachers: require("../models/Teacher.model"),
    timetables: require("../models/TimeTable.model"),
    tokenblacklists: require("../models/TokenBlacklist.model"),
    users: require("../models/Users.model"),
};

async function initializeRecords() {
    for (const Model of models.values()) await Model.initialize();
}

module.exports = { records, initializeRecords };
