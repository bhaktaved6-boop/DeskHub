// DeskHub -> Google Calendar. This runs in your own Google account.
// DeskHub sends it the events you add, change or delete, along with the key below.
// Keep this script private: anyone with the key and the web app link could add events.
const KEY = "__KEY__";

function doPost(e) {
  const reply = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return reply({ ok: false, error: "bad request" }); }
  if (!body || body.key !== KEY) return reply({ ok: false, error: "wrong key" });
  const cal = CalendarApp.getDefaultCalendar();
  if (body.ping) return reply({ ok: true, calendar: cal.getName() });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return reply({ ok: false, error: "busy" });
  try {
    const ids = PropertiesService.getScriptProperties(); // DeskHub id -> Google id, so a retry never adds a second copy
    return reply({ ok: true, results: (body.ops || []).map((op) => {
      try { return op.op === "delete" ? remove(cal, ids, op) : upsert(cal, ids, op); }
      catch (err) { return { id: op.id, error: String((err && err.message) || err) }; }
    }) });
  } finally { lock.releaseLock(); }
}

function known(cal, ids, op) {
  const gid = ids.getProperty(op.id) || op.gid;
  return gid ? cal.getEventById(gid) : null;
}

function upsert(cal, ids, op) {
  const day = op.date.split("-").map(Number);
  const allDay = new Date(day[0], day[1] - 1, day[2], 12);
  let ev = known(cal, ids, op);
  if (ev) {
    try {
      ev.setTitle(op.text);
      if (op.start) ev.setTime(new Date(op.start), new Date(op.end)); else ev.setAllDayDate(allDay);
    } catch (err) {
      if (!missing(err)) throw err;
      ev = null; // deleted in Google Calendar, then changed in DeskHub: add it again
    }
  }
  if (!ev) {
    const about = { description: "Added from DeskHub" };
    ev = op.start ? cal.createEvent(op.text, new Date(op.start), new Date(op.end), about) : cal.createAllDayEvent(op.text, allDay, about);
  }
  ids.setProperty(op.id, ev.getId());
  return { id: op.id, gid: ev.getId() };
}

function remove(cal, ids, op) {
  const ev = known(cal, ids, op);
  if (ev) { try { ev.deleteEvent(); } catch (err) { if (!missing(err)) throw err; } }
  ids.deleteProperty(op.id);
  return { id: op.id, deleted: true };
}

const missing = (err) => /does not exist|already been deleted|not found/i.test(String((err && err.message) || err));
