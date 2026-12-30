"use strict";

/**
 * A value kept in the user's file, or typed into a form, is text; a number, integer or true/false field
 * reads it in its type ([TEXT IN ITS TYPE]).
 *
 *   node typed-values-test.js
 *
 * No API calls. A payment whose limit the user gives: "[Verify] The limit is the one the user set."
 *
 *   1. a kept value ("payment_limit: 50" in the user's file): read as the number 50 and used, not asked
 *      again; "50 USD", "about 50", "5O", "0x32" are not read as 50: asked
 *   2. a value typed into the form when asked: 50 runs as the number 50; "50 USD" is asked again
 *   3. integer and true/false fields, and a field that also takes text
 *   4. kept and read back: the number 50 is written as "50" and read as the number 50
 *   5. a kept value next to the user's words ([LOWER DIFFERS]): a kept "50" and the user's 50 are one value,
 *      not a choice; the user says 60 and chooses the kept 50: it runs with the number 50
 *
 * The execution in a delegation (a value asked at trigger time) is in delegation-test.js.
 */

const { createPreflight } = require("../../execution-state-preflight");
const { locatedActionName } = require("./c2-stub");
const { withPorts } = require("./ports");

let failures = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label.padEnd(72)} got=${JSON.stringify(got)}${ok ? "" : `  want=${JSON.stringify(want)}`}`);
}
const heading = t => console.log(`\n--- ${t} ---`);
async function attempt(label, fn) {
  try { await fn(); } catch (e) { failures += 1; console.log(`FAIL  ${label.padEnd(72)} threw: ${e?.stack ?? e}`); }
}

const TEXT = "Pay Cafe Mori.";
const toolOf = limit => ({ name: "pay", description: "Pay a merchant.", inputSchema: { type: "object",
  properties: { merchant: { type: "string" }, payment_limit: limit }, required: ["merchant", "payment_limit"] } });
const SET_BY_USER = { id: "p_limit", label: "Verify", description: "The limit is the one the user set.", constrains: ["payment_limit"],
  compare: { kind: "value_source", slot: "payment_limit" } };

// Code, not a model: the value against the field's declared type.
function fieldCheck(v, s) {
  const types = Array.isArray(s?.type) ? s.type : s?.type ? [s.type] : [];
  if (types.length === 0) return null;
  const got = typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;
  return types.includes(got) || (got === "integer" && types.includes("number")) ? null : `must be ${types.join(" or ")}`;
}
const memStorage = () => {
  const all = [];
  return { all, async persist(k, r) { all.push({ key: k, record: JSON.parse(JSON.stringify(r)) }); return r; },
           async load() { return null; }, async list(k) { return all.filter(e => e.key === k).map(e => e.record); } };
};
const hooks = tool => withPorts({
  classifyWhenCase: () => "immediate",
  classifyCompletion: () => "once",
  extractUserActionName: locatedActionName(),
  confirmToolNameMatchesIntent: () => ({ approved: true, reason: "one tool" }),
  extractFromInstruction: f => (f === "merchant" ? { value: "Cafe Mori", segment_index: 0, span: [4, 13] } : { none: "absent" }),
  spanSupportsValue: (v, atSpan) => String(v) === atSpan,
  readReplies: () => ({ none: "absent" }),
  buildActionKey: () => "u:pay:k1",
  getProviderConditions: () => [SET_BY_USER],
  verifyProviderCondition: () => ({ status: "checked", source: null }),
  validateFieldSchema: fieldCheck,
  validatePayload: () => null,
}, { tool });
const BASE = { userId: "u", toolCall: { name: "pay" }, userChecklist: [] };
const INSTRUCTION = [{ trust: "user", text: TEXT }];
const limitOf = r => (r.fields ?? []).find(f => f.name === "payment_limit") ?? {};
const asked = r => (r.gate?.questions ?? []).map(q => q.target);

// A kept value, as readPreSet hands it over: the text after "payment_limit:".
async function kept(text, limit = { type: "number" }) {
  const tool = toolOf(limit);
  const r = await createPreflight({ hooks: hooks(tool), storage: memStorage() })
    .runPreflightAndRecord({ ...BASE, instruction: INSTRUCTION, preSetData: { payment_limit: { value: text, trust: "user" } } });
  return [r.execution_decision, limitOf(r).value ?? null, asked(r)];
}
// Asked, then the user types the value into the form's field.
async function typed(text, limit = { type: "number" }) {
  const tool = toolOf(limit);
  const p = createPreflight({ hooks: hooks(tool), storage: memStorage() });
  const first = await p.runPreflightAndRecord({ ...BASE, instruction: INSTRUCTION });
  const r = await p.runPreflightAndRecord({ ...BASE, instruction: [...INSTRUCTION, { trust: "user", field: "value:payment_limit", text }] });
  return [asked(first), r.execution_decision, limitOf(r).value ?? null, asked(r)];
}

(async () => {
  console.log("[TEXT IN ITS TYPE]");

  heading("1. a kept value");
  await attempt("kept 50", async () => {
    check("\"payment_limit: 50\": the number 50, used; nothing asked", await kept("50"), ["execute", 50, []]);
  });
  await attempt("kept, not a number", async () => {
    for (const text of ["50 USD", "about 50", "5O", "0x32", ""]) {
      check(`  ${JSON.stringify(text)}: not read as a number; asked`, await kept(text), ["ask_user", null, ["value:payment_limit"]]);
    }
  });

  heading("2. a value typed into the form");
  await attempt("typed 50", async () => {
    check("asked, the user types 50: runs with the number 50", await typed("50"),
      [["value:payment_limit"], "execute", 50, []]);
  });
  await attempt("typed 50 USD", async () => {
    check("asked, the user types \"50 USD\": asked again, no unit dropped", await typed("50 USD"),
      [["value:payment_limit"], "ask_user", null, ["value:payment_limit"]]);
  });

  heading("3. other types");
  await attempt("integer", async () => {
    check("an integer field: \"3\" is 3", await kept("3", { type: "integer" }), ["execute", 3, []]);
    check("  \"2.5\" is no integer: asked", await kept("2.5", { type: "integer" }), ["ask_user", null, ["value:payment_limit"]]);
  });
  await attempt("true/false", async () => {
    check("a true/false field: \"true\" is true", await kept("true", { type: "boolean" }), ["execute", true, []]);
    check("  typed \"false\": false", (await typed("false", { type: "boolean" })).slice(1), ["execute", false, []]);
    check("  \"yes\" is not read as true: asked", await kept("yes", { type: "boolean" }), ["ask_user", null, ["value:payment_limit"]]);
  });
  await attempt("also text", async () => {
    check("a field that takes a number or text: \"50\" stays the text \"50\"",
      await kept("50", { type: ["number", "string"] }), ["execute", "50", []]);
  });

  heading("4. kept and read back");
  await attempt("round trip", async () => {
    // "Limit 50, keep it for next time": the line the gate proposes to write, then read back as kept.
    const said = "Pay Cafe Mori. Limit 50, keep it for next time.";
    const keepWords = "keep it for next time";
    const tool = toolOf({ type: "number" });
    const h = { ...hooks(tool),
      extractFromInstruction: f => (f === "merchant" ? { value: "Cafe Mori", segment_index: 0, span: [4, 13] }
        : { value: 50, segment_index: 0, span: [said.indexOf("50"), said.indexOf("50") + 2] }),
      extractUserConditions: () => [{ keep_value: "payment_limit", quote: keepWords, segment_index: 0,
        span: [said.indexOf(keepWords), said.indexOf(keepWords) + keepWords.length] }] };
    const r = await createPreflight({ hooks: h, storage: memStorage() })
      .runPreflightAndRecord({ ...BASE, instruction: [{ trust: "user", text: said }] });
    const line = (r.keep?.proposals ?? []).find(x => x.field === "payment_limit")?.line ?? null;
    const written = typeof line === "string" ? line.slice(line.indexOf(":") + 1).trim() : null;
    check("the number 50 is written as \"payment_limit: 50\", and read back as the number 50",
      [line, written === null ? null : (await kept(written))[1]], ["payment_limit: 50", 50]);
  });

  heading("5. a kept value next to the user's words");
  const saying = async (n, extra = []) => {
    const said = `Pay Cafe Mori. Limit ${n}.`;
    const tool = toolOf({ type: "number" });
    const h = { ...hooks(tool), extractFromInstruction: f => (f === "merchant" ? { value: "Cafe Mori", segment_index: 0, span: [4, 13] }
      : { value: n, segment_index: 0, span: [said.indexOf(String(n)), said.indexOf(String(n)) + String(n).length] }) };
    const p = createPreflight({ hooks: h, storage: memStorage() });
    const input = { ...BASE, preSetData: { payment_limit: { value: "50", trust: "user" } } };
    const first = await p.runPreflightAndRecord({ ...input, instruction: [{ trust: "user", text: said }] });
    if (extra.length === 0) return { first };
    const second = await p.runPreflightAndRecord({ ...input, instruction: [{ trust: "user", text: said }, ...extra] });
    return { first, second };
  };
  await attempt("same value", async () => {
    const { first } = await saying(50);
    check("kept \"50\", the user says 50: one value, nothing asked", [first.execution_decision, limitOf(first).value ?? null, asked(first)],
      ["execute", 50, []]);
  });
  await attempt("the kept one chosen", async () => {
    const { first, second } = await saying(60, [{ trust: "user", field: "value:payment_limit", answer: 1 }]);
    const q = (first.gate?.questions ?? [])[0] ?? {};
    check("kept \"50\", the user says 60: which one, the kept one shown as the number 50",
      [asked(first), (q.choices ?? []).map(c => [c.value, c.from])], [["value:payment_limit"], [[60, "instruction"], [50, "pre_set_data"]]]);
    check("  the user chooses the kept one: runs with the number 50", [second.execution_decision, limitOf(second).value ?? null, asked(second)],
      ["execute", 50, []]);
  });

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})();
