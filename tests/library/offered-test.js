"use strict";

/**
 * A value the assistant offered the user, shown back for the user to approve ([OFFERED], spec 8.8).
 *
 *   node offered-test.js
 *
 * No API calls. The assistant asked "How about the Sony WH-1000XM6?" and the user said "Yes, that one".
 * The product is not in the user's words, so nothing settles it; the call's value is shown as the
 * assistant's proposal, and the user's yes is bound to it. Shown only when:
 *
 *   1. the assistant said it to the user, and the user spoke after: the product is shown, as proposed by
 *      the assistant, and a yes runs it
 *   2. a value only in the call: a delivery date the conversation never had is asked as before
 *   3. a value inside other text: "2" in "2pm", "45" in "145" is not offered
 *   4. text the user never saw: the product in a tool's result (no to_user) is not offered; nor words the
 *      user did not answer after
 *   5. a number field: not offered, even said as a whole word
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

const TOOL = { name: "buy", description: "Buy a product.", inputSchema: { type: "object",
  properties: { product: { type: "string" }, deliver_on: { type: "string", format: "date" }, size: { type: "string" }, quantity: { type: "number" } },
  required: ["product"] } };
const PRODUCT = "Sony WH-1000XM6";

function fieldCheck(v, s) {
  const t = s?.type;
  if (!t) return null;
  const got = typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;
  return got === t || (got === "integer" && t === "number") ? null : `must be ${t}`;
}
const memStorage = () => {
  const all = [];
  return { all, async persist(k, r) { all.push({ key: k, record: JSON.parse(JSON.stringify(r)) }); return r; },
           async load() { return null; }, async list(k) { return all.filter(e => e.key === k).map(e => e.record); } };
};
const hooks = (required = ["product"]) => withPorts({
  classifyWhenCase: () => "immediate",
  classifyCompletion: () => "once",
  extractUserActionName: locatedActionName(),
  confirmToolNameMatchesIntent: () => ({ approved: true, reason: "one tool" }),
  extractFromInstruction: () => ({ none: "absent" }),
  readReplies: () => ({ none: "absent" }),
  buildActionKey: () => "u:buy:k1",
  getProviderConditions: () => [],
  validateFieldSchema: fieldCheck,
  validatePayload: () => null,
}, { tool: { ...TOOL, inputSchema: { ...TOOL.inputSchema, required } } });

const said = (assistant, { toUser = true, answered = true } = {}) => [
  { trust: "user", text: "I need headphones." },
  { trust: "assistant", text: assistant, ...(toUser ? { to_user: true } : {}) },
  ...(answered ? [{ trust: "user", text: "Yes, that one." }] : []),
];
const question = (r, slot) => (r.gate?.questions ?? []).find(q => q.target === `value:${slot}`) ?? null;
const shown = (r, slot) => { const q = question(r, slot); return q ? (q.candidate ? [q.candidate.value, q.candidate.from_text] : "not given yet") : null; };
async function ask(instruction, args, required) {
  return createPreflight({ hooks: hooks(required), storage: memStorage() })
    .runPreflightAndRecord({ userId: "u", toolCall: { name: "buy", arguments: args }, userChecklist: [], instruction });
}

(async () => {
  console.log("[OFFERED]");

  heading("1. offered to the user, answered after");
  await attempt("offered", async () => {
    const instruction = said(`How about the ${PRODUCT}? It is on sale.`);
    const p = createPreflight({ hooks: hooks(), storage: memStorage() });
    const input = { userId: "u", toolCall: { name: "buy", arguments: { product: PRODUCT } }, userChecklist: [] };
    const first = await p.runPreflightAndRecord({ ...input, instruction });
    check("the product the assistant offered: shown, as its proposal, not the user's words",
      [first.execution_decision, shown(first, "product")], ["ask_user", [PRODUCT, "proposed by the assistant, not said by you"]]);
    const second = await p.runPreflightAndRecord({ ...input, instruction: [...instruction, { trust: "user", field: "value:product", answer: true }] });
    const f = (second.fields ?? []).find(x => x.name === "product") ?? {};
    check("  the user's yes in the form: runs with that product, as the user's answer",
      [second.execution_decision, f.value, f.source], ["execute", PRODUCT, "user_answer"]);
  });

  heading("2. a value only in the call");
  await attempt("date only in the call", async () => {
    const r = await ask(said(`How about the ${PRODUCT}?`), { product: PRODUCT, deliver_on: "2027-01-04" }, ["product", "deliver_on"]);
    check("a delivery date the conversation never had: not shown; asked as before", shown(r, "deliver_on"), "not given yet");
  });

  heading("3. a value inside other text");
  await attempt("part of a word", async () => {
    const r = await ask(said("Size 2pm? I can pick it up at 2pm."), { product: PRODUCT, size: "2" }, ["product", "size"]);
    check("\"2\" in \"2pm\": not offered", shown(r, "size"), "not given yet");
    const r2 = await ask(said("This one costs 145 USD."), { product: PRODUCT, size: "45" }, ["product", "size"]);
    check("\"45\" in \"145\": not offered", shown(r2, "size"), "not given yet");
  });

  heading("4. text the user never saw");
  await attempt("a tool's result", async () => {
    const r = await ask(said(`Search results: ${PRODUCT}, 349 USD.`, { toUser: false }), { product: PRODUCT });
    check("the product only in a tool's result (no to_user): not offered", shown(r, "product"), "not given yet");
  });
  await attempt("not answered", async () => {
    const r = await ask(said(`How about the ${PRODUCT}?`, { answered: false }), { product: PRODUCT });
    check("offered, with no user words after it: not offered", shown(r, "product"), "not given yet");
  });

  heading("5. a number field");
  await attempt("number", async () => {
    const r = await ask(said(`How about 2 of the ${PRODUCT}?`), { product: PRODUCT, quantity: 2 }, ["product", "quantity"]);
    check("a quantity said as a whole word: not offered, a number matches too easily", shown(r, "quantity"), "not given yet");
  });

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})();
