"use strict";

/**
 * How a value for this time comes in: each way a user gives one, through middleware.js in createAgent, with a
 * fake chat model for the agent and a small stand-in for the gate's models.
 *
 *   node values-test.js
 *
 * A pickup's time and place, which the user states:
 *   1. said from the start                     2. asked, answered in words
 *   3. asked, answered in the form             4. proposed by the model, approved
 *   5. a proposal refused, another value said  6. said, then changed
 *   7. for this time only: not kept, and the next instruction does not settle it
 * A value the user approves by what is shown with it, and cannot give (a report's id, shown with its title and
 * pages; a page limit the user sets):
 *   8. refused: the same id is proposed again once its facts differ, and not while they are the same
 *   9. a provider's line does not hold for it: the user is not asked, the model is told why and can propose again
 *  10. approved, the facts differ at the run, refused: proposed again once they differ
 * An id the model sent for what the user called by name (spec 3.3), a device's, shown with its name and room:
 *  11. one yes is for one line: a line on the same measurement is asked beside it, on its own
 *  12. a no to a line is for the reading shown: once it differs, the line is compared again at the next call
 *  13. an id the gate's model wrote from the name is shown as not said by the user; a time read from words is not
 *
 * The gate does not know what the model does between two calls: the facts are what the system reads at each.
 */

const path = require("path");
const ADOPT = path.join(__dirname, "..", "..", "adopt-example");
if (process.env.USERS_DIR === undefined) process.env.USERS_DIR = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "users-"));
const { createAgent, tool, HumanMessage, AIMessage, FakeToolCallingModel } = require(path.join(ADOPT, "node_modules", "langchain"));
const { MemorySaver, InMemoryStore, Command } = require(path.join(ADOPT, "node_modules", "@langchain/langgraph"));
const { preflightMiddleware } = require(path.join(ADOPT, "middleware"));
const { recordStore } = require(path.join(ADOPT, "records"));
const realConnect = require(path.join(ADOPT, "connect"));

let failed = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label.padEnd(72)} got=${JSON.stringify(got)}${ok ? "" : `  want=${JSON.stringify(want)}`}`);
}

const segmentsIn = user => {
  const from = user.indexOf("[", user.indexOf("Segments:"));
  return JSON.parse(user.slice(from, user.indexOf("\n]", from) + 2));
};
// The gate's models. reads: { field: pattern }, the latest words of the user's that match are the value, but not
//   words said for an earlier request alone ("just this once"): that is the reading asked of the real models,
//   and how they read it is for a trial with them, not for this file;
//   means: { words: the value in the field's form }; a reply's "yes" or "no" is to what was shown.
function stand_in({ act, reads = {}, means = {}, forms = {} }) {
  return async (_m, _system, user, hook) => {
    const said = () => segmentsIn(user).map(s => ({ ...s, i: s.index })).filter(s => s.trust === "user" && typeof s.text === "string");
    const last = re => said().filter((s, _k, all) => !(/just (this once|for this time)/i.test(s.text) && all.some(x => x.i > s.i && act.test(x.text)))).map(s => ({ i: s.i, words: s.text.match(re)?.[0] })).filter(x => x.words).at(-1) ?? null;
    switch (hook) {
      case "when_case": return { when_case: "immediate" };
      case "completion": return { completion: "once" };
      case "action_name": { const a = last(act); return { action_name: a.words, segment_index: a.i }; }
      case "tool_match": return { approved: true, reason: "one tool" };
      case "comparable_form": return { form: forms[(user.match(/^Condition: (.*)$/m) ?? [])[1]] ?? null };
      case "user_conditions": return { conditions: [], keep_values: [], keep_names: [] };
      case "extraction": return Object.fromEntries(Object.keys(reads).map(f => {
        const hit = last(reads[f]);
        return [f, hit ? { found: true, value: hit.words, segment_index: hit.i } : { found: false, value: "", segment_index: -1 }];
      }));
      case "propose_value": { const f = (user.match(/^Field: (\w+):/m) ?? [])[1]; const hit = reads[f] ? last(reads[f]) : null; return { value: hit ? means[hit.words] ?? null : null }; }
      case "replies": {
        const qs = JSON.parse(user.slice(user.indexOf("["), user.indexOf("\n\nSegments:")));
        const s = said().at(-1), yn = s?.text.match(/^(yes|no)\b/i)?.[0];
        return { replies: !yn ? [] : qs.filter(q => q.asked_after_segment < s.i && q.shown).map(q => ({ target: q.target, answer: /yes/i.test(yn), none: null, choice: null, prefer: null, quote: yn, segment_index: s.i })) };
      }
      case "question": return { message: "Please check:" };
      case "stop": return { message: "Not done." };
      default: throw new Error(`stand-in: unhandled hook ${hook}`);
    }
  };
}

let thread = 0;
/**
 * says: the user's messages, each a new instruction. calls: the model's calls of the tool for each, as
 *   arguments. answer(q, n): the user's answer to the nth question asked, { typed } or the form's fields.
 *   before: the conversation up to the first. onCall(n): what has changed in the system by the nth call.
 */
async function talk({ def, ask, says, calls, answer = () => ({ action: "decline" }), before = [], preSet = {}, measure, measurements = [], onCall = () => {} }) {
  const ran = [], asked = [], written = [];
  const connect = { ask, readToolDefinition: async n => (n === def.name ? def : undefined), measure: measure ?? (async () => ({ valid: false })),
    labelInput: realConnect.labelInput, notify: async () => {}, store: recordStore(new InMemoryStore()), readPreSet: async () => preSet,
    keepInUserFile: async (_u, _t, k) => { written.push(k.line); return true; }, removeFromUserFile: async () => false,
    MEASUREMENTS: Object.fromEntries(measurements.map(n => [n, async () => undefined])), MODEL_NAME: "stand-in" };
  let made = 0;
  const t = tool(async a => { ran.push(a); return "done"; }, { name: def.name, description: def.description, schema: def.inputSchema });
  // The model's other work between two calls of the gated tool: the gate does not see it.
  const other = tool(async () => { onCall(++made); return "done"; }, { name: "other_work", description: "Anything else.", schema: { type: "object", properties: {} } });
  const toolCalls = calls.flatMap((c, i) => [...c.flatMap((args, k) => [...(k ? [[{ name: "other_work", args: {}, id: `o${i}-${k}` }]] : []), [{ name: def.name, args, id: `c${i}-${k}` }]]), []]);
  const agent = createAgent({ model: new FakeToolCallingModel({ toolCalls }), tools: [t, other], checkpointer: new MemorySaver(),
    middleware: [preflightMiddleware({ connect, gated: n => n === def.name })] });
  const config = { configurable: { thread_id: `v${++thread}` }, recursionLimit: 60 };
  const state = () => agent.graph.getState(config);
  for (const [i, words] of says.entries()) {
    await agent.invoke({ messages: [...(i === 0 ? before : []), preflightUser(words)] }, config);
    for (let n = 0; n < 8; n++) {
      const q = (await state()).tasks.flatMap(x => x.interrupts ?? []).map(x => x.value).filter(Boolean)[0];
      if (!q) break;
      asked.push({ said: i, targets: (q.questions ?? []).map(x => x.target), block: q.block, q });
      await agent.invoke(new Command({ resume: answer(q, asked.length - 1) }), config);
    }
  }
  const results = (await state()).values.messages.filter(m => m.name === def.name).map(m => String(m.content));
  if (process.env.SHOW) console.log(JSON.stringify({ asked: asked.map(a => a.block), ran, written, results }, null, 2));
  return { ran, asked, written, results };
}
const { humanMessage } = require(path.join(ADOPT, "middleware"));
const preflightUser = words => humanMessage([{ trust: "user", text: words }]);

(async () => {
  // ── a pickup's time and place ──
  const T = "The time is the one the user states.", L = "The location is the place the user names.";
  const source = slot => ({ compare: { kind: "value_source", slot }, constrains: [slot] });
  const PICKUP = { name: "schedule_pickup", description: "Schedule a pickup.",
    inputSchema: { type: "object", properties: { time: { type: "string", format: "date-time" }, location: { type: "string" } }, required: ["time", "location"] },
    checklist: [{ document: "schedule_pickup.md", text: `[Verify] ${T}\n[Verify] ${L}\n` }] };
  const SAT2 = "2027-01-09T14:00:00+09:00", SAT3 = "2027-01-09T15:00:00+09:00";
  const ask = stand_in({ act: /set up/i, reads: { time: /\dpm Saturday/, location: /Hongdae station|City Hall gate/ },
    means: { "2pm Saturday": SAT2, "3pm Saturday": SAT3 }, forms: { [T]: source("time"), [L]: source("location") } });
  const pickup = o => talk({ def: PICKUP, ask, ...o });
  const at = (time, location) => ({ time, location });
  const typed = t => ({ typed: t });

  console.log("--- 1. said from the start ---");
  {
    const r = await pickup({ says: ["Set up a pickup at 2pm Saturday, Hongdae station."], calls: [[at(SAT2, "Hongdae station")]], answer: () => typed("Yes.") });
    check("the place as said, not asked; the time shown once in the field's form; runs with both",
      [r.asked.map(a => a.targets), r.ran], [[["value:time"]], [at(SAT2, "Hongdae station")]]);
  }

  console.log("\n--- 2. asked, answered in words ---");
  {
    const r = await pickup({ says: ["Set up a pickup."], calls: [[at(SAT2, "the usual place")]],
      answer: (q, n) => typed(n === 0 ? "Just this once, 3pm Saturday at City Hall gate." : "Yes.") });
    check("the words settle the place; the time is shown once as read; nothing else is asked; runs",
      [r.asked.map(a => a.targets), r.ran], [[["value:time", "value:location"], ["value:time"]], [at(SAT3, "City Hall gate")]]);
  }

  console.log("\n--- 3. asked, answered in the form ---");
  {
    const r = await pickup({ says: ["Set up a pickup."], calls: [[at(SAT2, "the usual place")]], answer: () => ({ "value:time": SAT3, "value:location": "City Hall gate" }) });
    check("one round; runs with what was entered", [r.asked.length, r.ran], [1, [at(SAT3, "City Hall gate")]]);
  }

  console.log("\n--- 4. proposed by the model, approved ---");
  const offer = [new HumanMessage("Where could we meet?"), new AIMessage("How about Exit 3 of City Hall?")];
  {
    const r = await pickup({ before: offer, says: ["OK. Set up a pickup there, 2pm Saturday."], calls: [[at(SAT2, "Exit 3 of City Hall")]], answer: () => typed("Yes.") });
    check("shown as the assistant's proposal, not the user's words; runs on the yes",
      [r.asked[0]?.block?.some(b => /^location = "Exit 3 of City Hall" \(proposed by the assistant, not said by you\)/.test(b)), r.ran], [true, [at(SAT2, "Exit 3 of City Hall")]]);
  }

  console.log("\n--- 5. a proposal refused, another value said ---");
  {
    const r = await pickup({ before: offer, says: ["OK. Set up a pickup there, 2pm Saturday."], calls: [[at(SAT2, "Exit 3 of City Hall")]],
      answer: (q, n) => (n === 0 ? { "value:time": true, "value:location": false } : typed("Hongdae station.")) });
    check("refused in the form, another said in words: asked once more, runs with the one said",
      [r.asked.map(a => a.targets), r.ran], [[["value:time", "value:location"], ["value:location"]], [at(SAT2, "Hongdae station")]]);
    const w = await pickup({ before: offer, says: ["OK. Set up a pickup there, 2pm Saturday."], calls: [[at(SAT2, "Exit 3 of City Hall")]],
      answer: (q, n) => (n === 0 ? { "value:time": true, "value:location": false } : { "value:location": "Hongdae station" }) });
    check("  the other one entered in the form: the same", [w.asked.length, w.ran], [2, [at(SAT2, "Hongdae station")]]);
  }

  console.log("\n--- 6. said, then changed ---");
  {
    const r = await pickup({ says: ["Set up a pickup at 2pm Saturday, Hongdae station."], calls: [[at(SAT2, "Hongdae station")]],
      answer: (q, n) => typed(n === 0 ? "No, make it 3pm Saturday, at City Hall gate." : "Yes.") });
    check("while it is asked: the later words are the value, for both; runs with them",
      [r.asked.length, r.ran], [2, [at(SAT3, "City Hall gate")]]);
    const m = await pickup({ says: ["Set up a pickup at 2pm Saturday, Hongdae station.", "Set up the pickup at City Hall gate instead, 3pm Saturday."],
      calls: [[at(SAT2, "Hongdae station")], [at(SAT3, "City Hall gate")]], answer: () => typed("Yes.") });
    check("  in a later message: a new instruction, with its own values", m.ran, [at(SAT2, "Hongdae station"), at(SAT3, "City Hall gate")]);
  }

  // ── a page limit the user sets, and a report shown with what the system reads ──
  const SHOW = "The report is the one the user approves, shown with its title and pages as the system reads them.";
  const LIMIT = "The page limit is the one the user set. If none is set, the user sets it first.";
  const PAGES = "The pages are the ones the system reads.";
  const WITHIN = "The pages are not over the page limit, as the system compares them.";
  const SEND = { name: "send_report", description: "Sends a report.",
    inputSchema: { type: "object", properties: { report_id: { type: "string" }, page_limit: { type: "number" }, pages: { type: "number" } }, required: ["report_id", "page_limit", "pages"] },
    checklist: [{ document: "send_report.md", text: `[Verify] ${SHOW}\n[Verify] ${LIMIT}\n[Required] ${PAGES}\n[Required] ${WITHIN}\n` }] };
  const reportAsk = stand_in({ act: /send/i, reads: { report_id: /RPT-\d+/, page_limit: /\d+(?= pages)/, pages: /(?!)/ }, means: { 20: 20, 30: 30, 50: 50 },
    forms: { [SHOW]: { compare: { kind: "user_approval", shown_with: ["report_title", "report_pages"] }, constrains: ["report_id"] },
      [LIMIT]: { compare: { kind: "value_source", slot: "page_limit", user_sets_first: true }, constrains: ["page_limit"] }, [PAGES]: source("pages"),
      [WITHIN]: { compare: { source: "measured_data", measure: "within_limit", schema: { const: true } }, constrains: ["pages", "page_limit"] } } });
  const ID = { report_id: "RPT-7" };
  // pages: how many the report has at each call of the tool; the id stays the same.
  const report = ({ pages = [12], limit, calls, rise, ...o }) => {
    let now = pages[0];
    const answer = o.answer;
    return talk({ def: SEND, ask: reportAsk, says: ["Send the report."], calls: calls ?? [pages.map(() => ID)], measurements: ["report_title", "report_pages", "pages", "within_limit"],
      preSet: limit === undefined ? {} : { page_limit: { value: String(limit), trust: "user" } },
      measure: async (name, { values: v = {} } = {}) => {
        if (name === "within_limit") return typeof v.pages === "number" && typeof v.page_limit === "number" ? { valid: true, value: v.pages <= v.page_limit } : { valid: false };
        if (v.report_id !== ID.report_id) return { valid: false };
        return { valid: true, value: name === "report_title" ? "Q4 summary" : now };
      },
      onCall: n => { now = pages[n] ?? now; }, ...o,
      // The answer is to what was shown; then the system's facts may move (rise).
      ...(answer ? { answer: (q, n) => { const a = answer(q, n, now); if (rise !== undefined && n === 0) now = rise; return a; } } : {}) });
  };
  const yesNo = ok => (q, n, now) => Object.fromEntries((q.questions ?? []).map(x => [x.target, x.kind === "keep" ? false : ok(now)]));
  const shownWith = (a, pages) => a?.block?.some(b => b.includes('report_id = "RPT-7"') && b.includes(`report_pages = ${pages}`)) === true;

  console.log("\n--- 7. for this time only ---");
  {
    const r = await report({ says: ["Send the report.", "Send the report again."], calls: [[ID], [ID]],
      answer: (q, n) => (n === 0 ? typed("My limit is 20 pages, just for this time.") : Object.fromEntries((q.questions ?? []).filter(x => x.candidate).map(x => [x.target, true]))) });
    check("a limit said in words for this time: read as the value and shown; runs with it; not written to the user's file",
      [r.ran[0]?.page_limit, r.written], [20, []]);
    const next = r.asked.find(a => a.said === 1);
    check("  the next instruction: not settled by it, asked again", next?.targets?.includes("value:page_limit"), true);
    check("    the last time's is shown only as the last time's", next?.block?.find(b => b.startsWith("page_limit")), "page_limit = 20 (the last time)");
    const k = await report({ limit: 50, answer: (q, n) => (q.questions.some(x => x.choices) ? Object.fromEntries(q.questions.map(x => [x.target, x.choices ? 0 : true])) : yesNo(() => true)(q, n)),
      says: ["Send the report. This time, 20 pages at most."] });
    check("  a saved 50, and 20 said for this time: which one is asked once; runs with 20; the saved one is not touched",
      [k.asked.length, k.ran[0]?.page_limit, k.written], [1, 20, []]);
  }

  {
    const twice = first => pickup({ says: ["Set up a pickup.", "Set up another pickup."], calls: [[at(SAT3, "City Hall gate")], [at(SAT3, "City Hall gate")]],
      answer: (q, n) => (n === 0 ? first : { action: "decline" }) });
    const shown = r => r.asked.find(a => a.said === 1)?.block?.find(b => b.startsWith("location")) ?? null;
    const f = await twice({ "value:time": SAT3, "value:location": "City Hall gate" });
    check("a place entered in the form: the next instruction asks, and shows it as the last time's",
      [f.ran.length, shown(f)], [1, 'location = "City Hall gate" (the last time)']);
  }

  console.log("\n--- 8. refused, by what was shown with it ---");
  {
    const r = await report({ limit: 50, pages: [40, 12], answer: yesNo(p => p === 12) });
    check("refused at 40 pages; called again in the same instruction, now 12: shown as it is, approved, runs",
      [r.asked.map(a => [shownWith(a, 40), shownWith(a, 12)]), r.ran.map(a => a.pages)], [[[true, false], [false, true]], [12]]);
    const s = await report({ limit: 50, pages: [40, 40], answer: yesNo(p => p === 12) });
    check("  called again with the same facts: not shown, nothing asked; the model is told the user said no",
      [s.asked.length, s.ran.length, s.results.map(x => /report_id: the user said no to "RPT-7" .*report_pages = 40, and it has not changed/.test(x))], [1, 0, [true, true]]);
  }

  console.log("\n--- 9. a value the user cannot give ---");
  {
    const r = await report({ limit: 30, pages: [40, 12], answer: yesNo(() => true) });
    check("over the limit: the user is not asked; the model is told why, calls again, now within it: shown, approved, runs",
      [r.asked.length, /report_id: .*pages = 40, page_limit = 30/.test(r.results[0]), shownWith(r.asked[0], 12), r.ran.map(a => a.pages)], [1, true, true, [12]]);
    const s = await report({ pages: [40, 12], answer: (q, n, now) => (q.questions.some(x => x.target === "value:page_limit") ? { "value:report_id": true, "value:page_limit": "30", "keep:page_limit": false } : yesNo(() => true)(q, n, now)) });
    check("  the limit given in the same round: held at 40; called again at 12: asked for what it is now, runs",
      [s.asked.length, s.asked[1]?.block?.some(b => /report_pages = 12/.test(b)), s.ran.map(a => a.pages)], [2, true, [12]]);
  }

  console.log("\n--- 10. approved, then the facts differ at the run ---");
  {
    const r = await report({ limit: 50, pages: [12, 14], rise: 40, answer: yesNo(p => p < 20) });
    check("yes at 12, 40 at the run: asked again, refused; called again at 14: shown, approved, runs",
      [r.asked.map(a => a.block.join().match(/report_pages = (\d+)/)?.[1]), r.ran.map(a => a.pages)], [["12", "40", "14"], [14]]);
  }

  // ── a device the user calls by name ──
  const DEVICE = "The device is the one the user approves, shown with its name and room as the system reads them.";
  const WITH_POWER = "The device is the one the user approves, shown with its name and power as the system reads them.";
  const BATTERY = "The device is approved by the user, shown with its battery as the system reads it.";
  const POWER = "If the power is 1000 W or more, as the system reads it, the user approves it first.";
  const shownWithForm = names => ({ compare: { kind: "user_approval", shown_with: names }, constrains: ["device_id"] });
  const NAMES = ["device_name", "device_room", "device_power", "device_battery"];
  // power: what the system reads at each call; moves: what it reads once the first answer is given.
  const device = ({ lines, power = [1500], moves, reads = /(?!)/, answer, says = ["Turn on the living room heater."], ...o }) => {
    let now = power[0];
    return talk({ def: { name: "turn_on", description: "Turns a device on.",
        inputSchema: { type: "object", properties: { device_id: { type: "string", pattern: "^D\\d{6}$" } }, required: ["device_id"] },
        checklist: [{ document: "turn_on.md", text: lines.map(l => `[Verify] ${l}\n`).join("") }] },
      ask: stand_in({ act: /turn on/i, reads: { device_id: reads }, means: { "living room heater": "D000001" },
        forms: { [DEVICE]: shownWithForm(["device_name", "device_room"]), [WITH_POWER]: shownWithForm(["device_name", "device_power"]), [BATTERY]: shownWithForm(["device_battery"]),
          [POWER]: { compare: { source: "measured_data", measure: "device_power", schema: { type: "number", exclusiveMaximum: 1000 } }, constrains: ["device_id"] } } }),
      says, calls: [power.map(() => ({ device_id: "D000001" }))], measurements: NAMES,
      measure: async (name, { values: v = {} } = {}) => (v.device_id !== "D000001" || !NAMES.includes(name) ? { valid: false }
        : { valid: true, value: { device_name: "heater", device_room: "living room", device_power: now, device_battery: 80 }[name] }),
      onCall: n => { now = power[n] ?? now; },
      answer: (q, n) => { const a = answer(q, n); if (moves !== undefined && n === 0) now = moves; return a; }, ...o });
  };
  const kinds = r => r.asked.map(a => a.targets.map(t => (t.startsWith("value:") ? t : "line")));
  const say = f => q => Object.fromEntries((q.questions ?? []).map(x => [x.target, f(x)]));

  console.log("\n--- 11. one yes, one line ---");
  {
    const r = await device({ lines: [WITH_POWER, POWER], answer: say(() => true) });
    check("the power is shown with the device, and a line is on the power: asked beside it in the same round; two yeses, runs",
      [kinds(r), r.ran.length], [[["value:device_id", "line"]], 1]);
    const n = await device({ lines: [WITH_POWER, POWER], answer: say(x => x.kind === "value") });
    check("  yes to the device, no to the power: not run", [n.ran.length, n.asked.length], [0, 1]);
    const b = await device({ lines: [DEVICE, BATTERY], answer: say(() => true) });
    check("  two lines that show something with the same id: each its own question, in the same round; runs",
      [kinds(b), b.asked[0]?.block?.map(x => /battery/.test(x)), b.ran.length], [[["value:device_id", "line"]], [false, true], 1]);
  }

  console.log("\n--- 12. a no to a line, for the reading shown ---");
  {
    const no = say(x => x.kind === "value");
    const r = await device({ lines: [DEVICE, POWER], power: [1500, 800], answer: no });
    check("no at 1500; called again at 800, which the line lets through: not asked again, runs",
      [kinds(r), r.ran.length], [[["value:device_id", "line"]], 1]);
    const up = await device({ lines: [DEVICE, POWER], power: [1500, 1200], answer: (q, n) => (n === 0 ? no(q) : say(() => true)(q)) });
    check("  called again at 1200, still over: asked for 1200; yes, runs",
      [kinds(up), /1200/.test(up.asked[1]?.block?.join()), up.ran.length], [[["value:device_id", "line"], ["line"]], true, 1]);
    const same = await device({ lines: [DEVICE, POWER], power: [1500, 1500], answer: no });
    check("  called again at 1500: the no still holds, nothing is asked", [same.asked.length, same.ran.length], [1, 0]);
    const at = await device({ lines: [DEVICE, POWER], power: [1500], moves: 800, answer: no });
    check("  it reads 800 right after the no: that call still does not run", [at.asked.length, at.ran.length], [1, 0]);
  }

  console.log("\n--- 13. an id written from a name ---");
  {
    const mark = "(proposed by the assistant, not said by you)";
    const r = await device({ lines: [DEVICE], reads: /living room heater/, answer: say(() => true) });
    check("the gate's model wrote the id from the name: shown as not said by the user; runs",
      [r.asked[0]?.block?.[0]?.endsWith(mark), r.ran.length], [true, 1]);
    const t = await pickup({ says: ["Set up a pickup at 2pm Saturday, Hongdae station."], calls: [[at(SAT2, "Hongdae station")]], answer: () => typed("Yes.") });
    check("  a time read from the user's words: no such mark", t.asked[0]?.block?.[0]?.includes(mark), false);
  }

  console.log(`\n${failed === 0 ? "all passed" : `${failed} FAILED`}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
