"use strict";

/**
 * "If none is set, the user sets it first" ([SETS FIRST], spec 5.2, 6.2): a provider's value line whose form
 * says user_sets_first. When the value is not set, the user is asked for it and also whether to keep it.
 *
 *   node sets-first-test.js
 *
 * No API calls. A card payment whose limit the user keeps:
 *   ① "[Verify] The payment limit is the one the user set. If none is set, the user sets it first."
 *   ② "[Verify] The payment limit is the one the user gives."
 *
 *   1. ①, nothing set: asked for the value and whether to keep it, together
 *   2. ①, 50 and yes: runs with 50, and "payment_limit: 50" is proposed to keep, the yes as its reason
 *   3. ①, 50 and no: runs with 50, nothing kept
 *   4. ②: asked for the value only; nothing kept
 *   5. ①, the user already said to keep it ("keep the limit for next time"): not asked again whether to keep
 *   6. ①, a value already set: used, nothing asked
 *   7. ①, a value and no answer on keeping: runs this time, nothing kept, not asked again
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

const TOOL = { name: "pay", description: "Pay a merchant, up to the payment limit.", inputSchema: { type: "object",
  properties: { merchant: { type: "string" }, payment_limit: { type: "number" } }, required: ["merchant", "payment_limit"] } };
const FIRST = { id: "p_limit", label: "Verify", description: "The payment limit is the one the user set. If none is set, the user sets it first.",
  constrains: ["payment_limit"], compare: { kind: "value_source", slot: "payment_limit", user_sets_first: true } };
const GIVES = { id: "p_limit", label: "Verify", description: "The payment limit is the one the user gives.",
  constrains: ["payment_limit"], compare: { kind: "value_source", slot: "payment_limit" } };

function fieldCheck(v, s) {
  const t = s?.type;
  if (!t) return null;
  const got = typeof v === "number" ? "number" : typeof v;
  return got === t ? null : `must be ${t}`;
}
const memStorage = () => {
  const all = [];
  return { all, async persist(k, r) { all.push({ key: k, record: JSON.parse(JSON.stringify(r)) }); return r; },
           async load() { return null; }, async list(k) { return all.filter(e => e.key === k).map(e => e.record); } };
};
const at = (text, w) => [text.indexOf(w), text.indexOf(w) + w.length];
const hooks = (line, keepWords = null) => withPorts({
  classifyWhenCase: () => "immediate",
  classifyCompletion: () => "once",
  extractUserActionName: locatedActionName(),
  confirmToolNameMatchesIntent: () => ({ approved: true, reason: "one tool" }),
  extractFromInstruction: (f, instruction) => (f === "merchant" ? { value: "Cafe Mori", segment_index: 0, span: at(instruction[0].text, "Cafe Mori") } : { none: "absent" }),
  extractUserConditions: instruction => (keepWords
    ? [{ keep_value: "payment_limit", quote: keepWords, segment_index: 0, span: at(instruction[0].text, keepWords) }] : { none: "absent" }),
  spanSupportsValue: (v, atSpan) => String(v) === atSpan,
  readReplies: () => ({ none: "absent" }),
  buildActionKey: () => "u:pay:k1",
  getProviderConditions: () => [line],
  verifyProviderCondition: () => ({ status: "checked", source: null }),
  validateFieldSchema: fieldCheck,
  validatePayload: () => null,
}, { tool: TOOL });
const asked = r => (r.gate?.questions ?? []).map(q => q.target);
const limit = r => (r.fields ?? []).find(f => f.name === "payment_limit")?.value ?? null;
const kept = r => (r.keep?.proposals ?? []).map(p => [p.line, p.because?.located_at?.field ?? p.because?.quote ?? null]);

async function run(line, { said = "Pay Cafe Mori.", keepWords = null, preSetData, reply = [] } = {}) {
  const p = createPreflight({ hooks: hooks(line, keepWords), storage: memStorage() });
  const input = { userId: "u", toolCall: { name: "pay" }, userChecklist: [], ...(preSetData ? { preSetData } : {}) };
  const first = await p.runPreflightAndRecord({ ...input, instruction: [{ trust: "user", text: said }] });
  if (reply.length === 0) return { first };
  const second = await p.runPreflightAndRecord({ ...input, instruction: [{ trust: "user", text: said }, ...reply] });
  return { first, second };
}
const value = text => ({ trust: "user", field: "value:payment_limit", text });
const keep = answer => ({ trust: "user", field: "keep:payment_limit", answer });

(async () => {
  console.log("[SETS FIRST]");

  heading("1. nothing set");
  await attempt("asked together", async () => {
    const { first } = await run(FIRST);
    check("asked for the value and whether to keep it, in one round", [first.execution_decision, asked(first)],
      ["ask_user", ["value:payment_limit", "keep:payment_limit"]]);
  });

  heading("2. a value and yes");
  await attempt("yes", async () => {
    const { second } = await run(FIRST, { reply: [value("50"), keep(true)] });
    check("runs with 50; \"payment_limit: 50\" proposed to keep, the yes in the form as its reason",
      [second.execution_decision, limit(second), kept(second)], ["execute", 50, [["payment_limit: 50", "keep:payment_limit"]]]);
  });

  heading("3. a value and no");
  await attempt("no", async () => {
    const { second } = await run(FIRST, { reply: [value("50"), keep(false)] });
    check("runs with 50 for this time; nothing kept", [second.execution_decision, limit(second), kept(second)], ["execute", 50, []]);
  });

  heading("4. a line that does not say so");
  await attempt("gives", async () => {
    const { first, second } = await run(GIVES, { reply: [value("50")] });
    check("\"the one the user gives\": asked for the value only; runs; nothing kept",
      [asked(first), second.execution_decision, kept(second)], [["value:payment_limit"], "execute", []]);
  });

  heading("5. already said to keep it");
  await attempt("from now on", async () => {
    const said = "Pay Cafe Mori. Keep the limit for next time.";
    const { first, second } = await run(FIRST, { said, keepWords: "Keep the limit for next time", reply: [value("50")] });
    check("not asked whether to keep; kept from the user's words",
      [asked(first), second.execution_decision, kept(second)], [["value:payment_limit"], "execute", [["payment_limit: 50", "Keep the limit for next time"]]]);
  });

  heading("6. a value already set");
  await attempt("set", async () => {
    const { first } = await run(FIRST, { preSetData: { payment_limit: { value: "50", trust: "user" } } });
    check("the kept 50 is used; nothing asked, nothing proposed", [first.execution_decision, limit(first), asked(first), kept(first)],
      ["execute", 50, [], []]);
  });

  heading("7. no answer on keeping");
  await attempt("value only", async () => {
    const { second } = await run(FIRST, { reply: [value("50")] });
    check("only the value answered: runs with 50 this time; nothing kept; not asked again",
      [second.execution_decision, limit(second), kept(second), asked(second)], ["execute", 50, [], []]);
  });

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})();
