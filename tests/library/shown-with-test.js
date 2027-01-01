"use strict";

/**
 * An id the user cannot recognize, approved with what the system reads for it ([SHOWN WITH], spec 5.2, 6.3).
 *
 *   node shown-with-test.js
 *
 * No API calls. A shop whose tool takes a product id, and the provider's line:
 *   [Verify] The product is the one the user approves, shown with its name and price as the catalog reads them.
 * in the form { kind: "user_approval", shown_with: ["product_name", "product_price"] }.
 *
 *   1. the assistant offered a product and called with its id: the id is shown with the catalog's name and
 *      price, as the assistant's proposal; read only to show it; one question, not two
 *   2. the user's yes: runs; the line is approved for that bundle
 *   3. the assistant said A and called with B's id: B's name, as the catalog reads it, is shown
 *   4. an id the catalog cannot read: not shown, and not asked for; the reason says what could not be read
 *   5. approved, then the name reads differently: asked again, showing what is read now
 *   6. a slot with no such line: as before (the id, not in the conversation, is not given yet)
 *   7. a delegation: approved when it opened; at a later execution the price reads differently and no one
 *      can be asked: not run, recorded as such; the same price: runs
 *   8. a line naming a fact no measurement reads (its color): no form; the record keeps the line and what the
 *      system can measure in one entry, so whoever wrote it sees what is missing; nothing is kept, so the
 *      next run translates it again. A name the form gave that no measurement reads is named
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

const TOOL = { name: "buy_product", description: "Buy a product from the catalog.", inputSchema: { type: "object",
  properties: { product_id: { type: "string", pattern: "^P\\d{6}$" } }, required: ["product_id"] } };
const SHOW = { id: "p_show", label: "Verify", description: "The product is the one the user approves, shown with its name and price as the catalog reads them.",
  constrains: ["product_id"], compare: { kind: "user_approval", shown_with: ["product_name", "product_price"] } };
const SONY = "P000001", BOSE = "P000002";

function fieldCheck(v, s) {
  if (s?.type === "string" && typeof v !== "string") return "must be a string";
  if (s?.pattern && !new RegExp(s.pattern).test(v)) return `must match ${s.pattern}`;
  return null;
}
const memStorage = () => {
  const all = [];
  return { all, async persist(k, r) { all.push({ key: k, record: JSON.parse(JSON.stringify(r)) }); return r; },
           async load() { return null; }, async list(k) { return all.filter(e => e.key === k).map(e => e.record); } };
};
// The catalog: what the system reads for an id. It may change between runs.
function catalog() {
  return { [SONY]: { name: "Sony WH-1000XM6", price: 349 }, [BOSE]: { name: "Bose QC Ultra", price: 299 } };
}
const hooks = (cat, lines = [SHOW]) => withPorts({
  classifyWhenCase: () => "immediate",
  classifyCompletion: () => "once",
  extractUserActionName: locatedActionName(),
  confirmToolNameMatchesIntent: () => ({ approved: true, reason: "one tool" }),
  extractFromInstruction: () => ({ none: "absent" }),
  readReplies: () => ({ none: "absent" }),
  buildActionKey: () => "u:buy:k1",
  getProviderConditions: () => lines,
  measure: (name, { values }) => {
    const p = cat[values?.product_id];
    if (!p) return { valid: false };
    return name === "product_name" ? { valid: true, value: p.name } : name === "product_price" ? { valid: true, value: p.price } : undefined;
  },
  verifyProviderCondition: () => ({ status: "unverified", source: null }),
  validateFieldSchema: fieldCheck,
  validatePayload: () => null,
}, { tool: TOOL });

const said = assistant => [
  { trust: "user", text: "I need noise-cancelling headphones." },
  { trust: "assistant", to_user: true, text: assistant },
  { trust: "user", text: "Yes, that one." },
];
const question = r => (r.gate?.questions ?? []).find(q => q.target === "value:product_id") ?? null;
const item = (r, id) => (r.provider_checklist ?? []).find(c => c.id === id) ?? {};
const targets = r => (r.gate?.questions ?? []).map(q => q.target);
const yes = { trust: "user", field: "value:product_id", answer: true };

async function rounds(cat, instruction, id, { lines, between } = {}) {
  const p = createPreflight({ hooks: hooks(cat, lines), storage: memStorage() });
  const input = { userId: "u", toolCall: { name: "buy_product", arguments: { product_id: id } }, userChecklist: [] };
  const first = await p.runPreflightAndRecord({ ...input, instruction });
  if (between) between(cat);
  const second = await p.runPreflightAndRecord({ ...input, instruction: [...instruction, yes] });
  return { first, second };
}

(async () => {
  console.log("[SHOWN WITH]");

  heading("1. offered, called with its id");
  await attempt("shown", async () => {
    const { first } = await rounds(catalog(), said("How about the Sony WH-1000XM6? It is 349 USD."), SONY);
    const q = question(first) ?? {};
    check("the id, with the catalog's name and price, as the assistant's proposal",
      [first.execution_decision, q.candidate?.value, q.candidate?.facts, q.candidate?.from_text],
      ["ask_user", SONY, { product_name: "Sony WH-1000XM6", product_price: 349 }, "proposed by the assistant, not said by you"]);
    check("  one question: the line is not asked on its own", targets(first), ["value:product_id"]);
    check("  read only to show it (5.2)", (first.measurements ?? []).filter(m => m.for_display).map(m => m.name), ["product_name", "product_price"]);
  });

  heading("2. the user's yes");
  await attempt("yes", async () => {
    const { second } = await rounds(catalog(), said("How about the Sony WH-1000XM6?"), SONY);
    check("runs; the line approved for the bundle shown",
      [second.execution_decision, item(second, "p_show").status, item(second, "p_show").source, item(second, "p_show").approval?.shown],
      ["execute", "checked", "user_answer", { product_id: SONY, product_name: "Sony WH-1000XM6", product_price: 349 }]);
  });

  heading("3. said A, called with B");
  await attempt("A and B", async () => {
    const { first } = await rounds(catalog(), said("How about the Sony WH-1000XM6?"), BOSE);
    check("the name shown is B's, as the catalog reads it, not what the assistant said",
      question(first)?.candidate?.facts, { product_name: "Bose QC Ultra", product_price: 299 });
  });

  heading("4. an id the catalog cannot read");
  await attempt("unread", async () => {
    const { first } = await rounds(catalog(), said("How about these?"), "P999999");
    const q = question(first) ?? {};
    const why = (first.gate?.exhausted ?? [])[0]?.not_askable?.[0] ?? {};
    check("not shown, and not asked: the user does not know the id; told what could not be read",
      [first.execution_decision, targets(first), why.slot, /could not read product_name, product_price for "P999999"/.test(why.why ?? "")],
      ["exhausted", [], "product_id", true]);
    check("  the reason says so, and the record keeps which facts",
      [/could not read product_name, product_price for "P999999"/.test(first.reason ?? ""),
       (first.value_checks ?? []).find(c => c.id === "product_id:candidate" && c.status === "rejected")?.unread], [true, ["product_name", "product_price"]]);
  });

  heading("5. the name changes after the yes");
  await attempt("changed", async () => {
    const { second } = await rounds(catalog(), said("How about the Sony WH-1000XM6?"), SONY,
      { between: cat => { cat[SONY].name = "Sony WH-1000XM6 (refurbished)"; } });
    check("not run: asked again, showing what is read now",
      [second.execution_decision, targets(second), (second.gate?.questions ?? []).find(q => q.target === "approve:p_show")?.shown?.product_name],
      ["ask_user", ["approve:p_show"], "Sony WH-1000XM6 (refurbished)"]);
  });

  heading("6. no such line");
  await attempt("absent", async () => {
    const { first } = await rounds(catalog(), said("How about the Sony WH-1000XM6?"), SONY, { lines: [] });
    check("the id, not in the conversation, is not given yet, as before", [question(first)?.candidate ?? null], [null]);
  });

  heading("7. a delegation");
  const delegation = async () => {
    const cat = catalog();
    const h = { ...hooks(cat), classifyWhenCase: () => "conditional", classifyCompletion: () => "until_closed" };
    const p = createPreflight({ hooks: h, storage: memStorage() });
    const instruction = said("How about the Sony WH-1000XM6?");
    const base = { userId: "u", toolCall: { name: "buy_product", arguments: { product_id: SONY } } };
    await p.openDelegation({ ...base, instruction });
    const open = await p.openDelegation({ ...base, instruction: [...instruction, yes] });
    const exec = args => p.runExecution({ delegationKey: open.action_key ?? open.delegation_key, execution: "e1", toolCall: { name: "buy_product", arguments: { product_id: SONY } }, ...args });
    return { cat, open, exec };
  };
  await attempt("opened", async () => {
    const { open } = await delegation();
    check("opened with the bundle approved", [open.execution_decision, item(open, "p_show").approval?.shown?.product_price], ["deferred", 349]);
  });
  await attempt("price changed, no one to ask", async () => {
    const { cat, exec } = await delegation();
    cat[SONY].price = 399;
    const r = await exec({ userReachable: false });
    check("not run: user_unavailable, the price read now in the record",
      [r.execution_decision, item(r, "p_show").measured_shown?.product_price], ["user_unavailable", 399]);
  });
  await attempt("same price", async () => {
    const { exec } = await delegation();
    const r = await exec({ userReachable: false });
    check("  the same bundle: runs on the approval given when it opened", r.execution_decision, "execute");
  });

  heading("8. a fact no measurement reads");
  await attempt("beside the line", async () => {
    const line = "The product is the one the user approves, shown with its color as the catalog reads it.";
    let asked = 0;
    const h = { ...hooks(catalog(), undefined),
      readToolDefinition: () => ({ ...TOOL, checklist: [{ document: "buy_product.md", text: `[Verify] ${line}` }] }),
      getMeasurableNames: () => ["product_name", "product_price"],
      proposeComparableForm: () => { asked++; return null; } };
    delete h.getProviderConditions;
    const p = createPreflight({ hooks: h, storage: memStorage() });
    const input = { userId: "u", toolCall: { name: "buy_product", arguments: { product_id: SONY } }, userChecklist: [], instruction: said("How about it?") };
    const r = await p.runPreflightAndRecord(input);
    const c = (r.provider_checklist ?? [])[0] ?? {};
    const told = (r.gate?.definition_repair ?? [])[0] ?? {};
    check("no form: back to the provider; the line and what the system can measure, in one entry",
      [r.execution_decision, c.route, told.description, told.note],
      ["definition_repair", "definition_repair", line,
       "the line could not be put into a comparable form: no form was proposed for this line; measurements this system reads: product_name, product_price"]);
    await p.runPreflightAndRecord(input);
    check("  nothing kept: the next run translates it again", asked, 2);
  });
  await attempt("a name the form gave", async () => {
    const h = { ...hooks(catalog(), undefined),
      readToolDefinition: () => ({ ...TOOL, checklist: [{ document: "buy_product.md", text: "[Verify] The product is the one the user approves, shown with its color." }] }),
      getMeasurableNames: () => ["product_name", "product_price"],
      proposeComparableForm: () => ({ none: true, why: "the form names facts to show that no measurement here reads: product_color" }) };
    delete h.getProviderConditions;
    const r = await createPreflight({ hooks: h, storage: memStorage() }).runPreflightAndRecord({
      userId: "u", toolCall: { name: "buy_product", arguments: { product_id: SONY } }, userChecklist: [], instruction: said("How about it?") });
    check("  a name the form gave that no measurement reads: named, beside the list",
      (r.gate?.definition_repair ?? [])[0]?.note,
      "the line could not be put into a comparable form: no form fits: the form names facts to show that no measurement here reads: product_color; measurements this system reads: product_name, product_price");
  });

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})();
