"use strict";

/**
 * Legitimate requests run: whole flows through middleware.js in createAgent, with a fake chat model for the
 * agent and a small stand-in for the gate's models. Most tests here check what stops; these check that what
 * should run does.
 *
 *   node runs-test.js
 *
 *   1. values a model makes within a delegation (x-settled-at-execution): each message goes out, only the
 *      one a line forbids is held
 *   2. a provider's [Verify] in a measured form: inside it runs, outside it the user is asked, and a yes runs
 *   3. a user's [Verify] with a form ("ask me if over 30 USD"): the form confirmed once, then inside it runs
 *      and outside it is asked
 *   4. an id shown with what the system reads ([SHOWN WITH]): the assistant offered product A and called with
 *      B's id; the user is shown B's name and price as the catalog reads them, and approves what will run
 *   5. one round ([ONE ROUND]): a price line on the same measurement is approved by the same yes; a charge
 *      line on another measurement is asked side by side, in the same round
 *   6. the card payment's six lines (README) with the shop line, in one tool: the amount the payment system
 *      reads is read with the product shown ([READ WITH THE CANDIDATE]); approval from a set amount is asked
 *      in the same round, with the amount; a change after the yes is asked again
 *   7. the [Required] limit read with the product shown ([REQUIRED WITH THE CANDIDATE]): over the limit, the
 *      product is not shown for approval and why is told, nothing decided; the next product the model
 *      proposes is shown and bought. With no limit set: the product, the limits and whether to keep them
 *      are asked, and the limit answered is held to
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

// The gate's models, for one instruction in one segment: the act, the values it states, and a form per line.
function stand_in({ act, completion = "once", fields = [], values = {}, forms = {}, userForm = null }) {
  return async (m, system, user, hook) => {
    if (hook === "when_case") return { when_case: "immediate" };
    if (hook === "completion") return { completion };
    if (hook === "action_name") return { action_name: act, segment_index: 0 };
    if (hook === "tool_match") return { approved: true, reason: "one tool" };
    if (hook === "comparable_form") {
      const by = (user.match(/^Declared by: (\w+)/m) ?? [])[1];
      const wording = (user.match(/^Condition: (.*)$/m) ?? [])[1] ?? "";
      return { form: by === "user" ? userForm : (forms[wording] ?? null) };
    }
    if (hook === "user_conditions") return { conditions: [], keep_values: [], keep_names: [] };
    if (hook === "extraction") {
      return Object.fromEntries(fields.map(f => [f, f in values ? { found: true, value: String(values[f]), segment_index: 0 } : { found: false, value: "", segment_index: -1 }]));
    }
    if (hook === "propose_value") {
      const field = (user.match(/^Field: (\w+):/m) ?? [])[1];
      return { value: field in values ? values[field] : null };
    }
    if (hook === "replies") {
      let qs, segs;
      try {
        qs = JSON.parse(user.slice(user.indexOf("["), user.indexOf("\n\nSegments:")));
        const from = user.indexOf("[", user.indexOf("Segments:"));
        segs = JSON.parse(user.slice(from, user.indexOf("\n]", from) + 2));
      } catch { return { replies: [] }; }
      const last = segs.length - 1;
      return { replies: /^yes\b/i.test(segs[last]?.text ?? "") ? qs.filter(q => q.asked_after_segment < last).map(q => ({
        target: q.target, answer: true, none: null, choice: null, prefer: null, quote: "yes", segment_index: last })) : [] };
    }
    if (hook === "question") return { message: "Please check:" };
    if (hook === "stop") return { message: "Not done." };
    throw new Error(`stand-in: unhandled hook ${hook}`);
  };
}

let thread = 0;
function flow({ def, text, ask, measure, measurements = [], toolCalls, userChecklist = [], before = [], preSet = {} }) {
  const ran = [];
  const connect = {
    ask, readToolDefinition: async n => (n === def.name ? def : undefined), measure,
    labelInput: realConnect.labelInput, notify: async () => {}, store: recordStore(new InMemoryStore()),
    readPreSet: async () => preSet, MEASUREMENTS: Object.fromEntries(measurements.map(n => [n, async () => undefined])), MODEL_NAME: "stand-in",
  };
  const t = tool(async args => { ran.push(args); return "done"; }, { name: def.name, description: def.description, schema: def.inputSchema });
  const agent = createAgent({ model: new FakeToolCallingModel({ toolCalls }), tools: [t], checkpointer: new MemorySaver(),
    middleware: [preflightMiddleware({ connect, labelMessage: (msg, i) => [{ trust: "user", text: i === before.length ? text : String(msg.content) }], userChecklist })] });
  const config = { configurable: { thread_id: `r${++thread}` } };
  const waiting = async () => (await agent.graph.getState(config)).tasks.flatMap(x => x.interrupts ?? []).map(x => x.value);
  return { ran, waiting, start: () => agent.invoke({ messages: [...before, new HumanMessage(text)] }, config),
           resume: value => agent.invoke(new Command({ resume: value }), config) };
}

(async () => {
  console.log("--- 1. values a model makes within a delegation ---");
  {
    const LINE = "The message mentions no home address, as the system reads it.";
    const def = { name: "reply_to_buyer", description: "Send one message to a buyer of the listing.",
      inputSchema: { type: "object", properties: { listing_id: { type: "string" },
        message: { type: "string", "x-settled-at-execution": true } }, required: ["listing_id", "message"] },
      checklist: [{ document: "reply_to_buyer.md", text: `[Required] ${LINE}\n` }] };
    const call = (id, message) => [{ name: def.name, args: { listing_id: "LST-2291", message }, id }];
    const f = flow({ def, text: "Answer every buyer of LST-2291.",
      ask: stand_in({ act: "Answer every buyer", completion: "until_closed", fields: ["listing_id", "message"], values: { listing_id: "LST-2291" },
        forms: { [LINE]: { compare: { source: "measured_data", measure: "message_has_address", schema: { const: false } }, constrains: ["message"] } } }),
      measurements: ["message_has_address"],
      measure: async (name, s) => (name === "message_has_address" ? { valid: true, value: /Mapo-gu/.test(s?.values?.message ?? "") } : { valid: false }),
      toolCalls: [call("c1", "Hi, 95 works for me."), call("c2", "Come to 12 Mapo-gu, Seoul."), call("c3", "Pick it up Saturday?"), []] });
    await f.start();
    check("each message the model made goes out; only the one with the address is held",
      f.ran.map(a => a.message), ["Hi, 95 works for me.", "Pick it up Saturday?"]);
  }

  console.log("\n--- 2. a provider's [Verify] in a measured form ---");
  {
    const LINE = "If the amount is 30 USD or more, as the payment system reads it, the user approves it first.";
    const def = { name: "pay_by_card", description: "Pay a merchant by card.",
      inputSchema: { type: "object", properties: { merchant: { type: "string" } }, required: ["merchant"] },
      checklist: [{ document: "pay_by_card.md", text: `[Verify] ${LINE}\n` }] };
    const pay = amount => flow({ def, text: "Pay Cafe Mori.",
      ask: stand_in({ act: "Pay", fields: ["merchant"], values: { merchant: "Cafe Mori" },
        forms: { [LINE]: { compare: { source: "measured_data", measure: "charge_amount", schema: { type: "number", exclusiveMaximum: 30 } }, constrains: [] } } }),
      measurements: ["charge_amount"],
      measure: async name => (name === "charge_amount" ? { valid: true, value: amount } : { valid: false }),
      toolCalls: [[{ name: def.name, args: { merchant: "Cafe Mori" }, id: "c1" }], []] });
    const ten = pay(10);
    await ten.start();
    check("10: paid, nothing asked", [ten.ran.length, (await ten.waiting()).length], [1, 0]);
    const more = pay(35);
    await more.start();
    const [q] = await more.waiting();
    check("35: not paid yet; the user is asked, for the amount measured",
      [more.ran.length, q?.block], [0, [`${LINE} — for charge_amount = 35`]]);
    await more.resume({ [q.questions[0].target]: true });
    check("  yes: paid", more.ran.length, 1);
  }

  console.log("\n--- 3. a user's [Verify] with a form ---");
  {
    const WORDS = "Ask me if the price is over 30 USD.";
    const def = { name: "pay_by_card", description: "Pay a merchant by card.",
      inputSchema: { type: "object", properties: { merchant: { type: "string" }, price: { type: "number" } }, required: ["merchant", "price"] },
      checklist: [] };
    const pay = (price, text) => flow({ def, text,
      ask: stand_in({ act: "Pay", fields: ["merchant", "price"], values: { merchant: "Cafe Mori", price },
        userForm: { compare: { type: "number", maximum: 30 }, constrains: ["price"] } }),
      measure: async () => ({ valid: false }),
      userChecklist: [{ id: "u_ask", label: "Verify", stated_as: WORDS, in_words: true }],
      toolCalls: [[{ name: def.name, args: { merchant: "Cafe Mori", price }, id: "c1" }], []] });
    // Every question answered yes, round after round, until nothing waits: what was asked, and what ran.
    const answerAll = async f => {
      const asked = [];
      await f.start();
      for (let i = 0; i < 5; i++) {
        const [q] = await f.waiting();
        if (!q) break;
        asked.push(...(q.questions ?? []).map(x => ({ kind: x.kind, block: q.block })));
        await f.resume(Object.fromEntries((q.questions ?? []).map(x => [x.target, true])));
      }
      return asked;
    };
    const ten = pay(10, "Pay Cafe Mori 10 USD.");
    const asked10 = await answerAll(ten);
    const form = asked10.find(x => x.kind === "confirm_form");
    check("10: the user confirms the form, whose words say what is asked; no approval; paid",
      [Boolean(form), form ? form.block.some(l => /Otherwise the user is asked/.test(l)) : false, asked10.some(x => x.kind === "approve"), ten.ran.length],
      [true, true, false, 1]);
    const forty = pay(40, "Pay Cafe Mori 40 USD.");
    const asked40 = await answerAll(forty);
    const approve = asked40.find(x => x.kind === "approve");
    check("40: outside the form: asked to approve, for the price shown; yes: paid",
      [approve ? approve.block.includes(`${WORDS} — for price = 40`) : false, forty.ran.length], [true, 1]);
  }

  console.log("\n--- 4. an id shown with what the system reads ---");
  {
    const LINE = "The product is the one the user approves, shown with its name and price as the catalog reads them.";
    const CATALOG = { P000001: { name: "Sony WH-1000XM6", price: 349 }, P000002: { name: "Bose QC Ultra", price: 299 } };
    const def = { name: "buy_product", description: "Buy a product from the catalog.",
      inputSchema: { type: "object", properties: { product_id: { type: "string", pattern: "^P\\d{6}$" } }, required: ["product_id"] },
      checklist: [{ document: "buy_product.md", text: `The user here is the shopper.\n\n[Verify] ${LINE}\n` }] };
    const f = flow({ def, text: "Yes, that one.",
      before: [new HumanMessage("Buy me noise-cancelling headphones."), new AIMessage("How about the Sony WH-1000XM6? It is 349 USD.")],
      ask: stand_in({ act: "Buy", fields: ["product_id"],
        forms: { [LINE]: { compare: { kind: "user_approval", shown_with: ["product_name", "product_price"] }, constrains: ["product_id"] } } }),
      measurements: ["product_name", "product_price"],
      measure: async (name, s) => {
        const p = CATALOG[s?.values?.product_id];
        if (!p) return { valid: false };
        return name === "product_name" ? { valid: true, value: p.name } : name === "product_price" ? { valid: true, value: p.price } : { valid: false };
      },
      // The assistant said the Sony, and calls with the Bose's id.
      toolCalls: [[{ name: def.name, args: { product_id: "P000002" }, id: "c1" }], []] });
    await f.start();
    const [q] = await f.waiting();
    if (process.env.SHOW) console.log(JSON.stringify(q, null, 2));
    check("not bought yet; one question: the id the call carries, with the name and price the catalog reads for it",
      [f.ran.length, (q?.questions ?? []).map(x => x.target), q?.block],
      [0, ["value:product_id"], ['product_id = "P000002" — product_name = "Bose QC Ultra", product_price = 299 (proposed by the assistant, not said by you)']]);
    await f.resume({ "value:product_id": true });
    check("  yes: bought, what the user saw", f.ran, [{ product_id: "P000002" }]);
  }

  console.log("\n--- 5. one round ---");
  {
    const SHOW = "The product is the one the user approves, shown with its name and price as the catalog reads them.";
    const PRICE = "If the price is 300 USD or more, as the catalog reads it, the user approves it first.";
    const CHARGE = "If the charge is 300 USD or more, as the payment system reads it, the user approves it first.";
    const CATALOG = { P000001: { name: "Sony WH-1000XM6", price: 349 } };
    const shop = lines => {
      const def = { name: "buy_product", description: "Buy a product from the catalog.",
        inputSchema: { type: "object", properties: { product_id: { type: "string", pattern: "^P\\d{6}$" } }, required: ["product_id"] },
        checklist: [{ document: "buy_product.md", text: lines.map(l => `[Verify] ${l}`).join("\n") + "\n" }] };
      const forms = { [SHOW]: { compare: { kind: "user_approval", shown_with: ["product_name", "product_price"] }, constrains: ["product_id"] },
        [PRICE]: { compare: { source: "measured_data", measure: "product_price", schema: { type: "number", exclusiveMaximum: 300 } }, constrains: [] },
        [CHARGE]: { compare: { source: "measured_data", measure: "charge_amount", schema: { type: "number", exclusiveMaximum: 300 } }, constrains: [] } };
      return flow({ def, text: "Yes, that one.",
        before: [new HumanMessage("Buy me noise-cancelling headphones."), new AIMessage("How about the Sony WH-1000XM6?")],
        ask: stand_in({ act: "Buy", fields: ["product_id"], forms }),
        measurements: ["product_name", "product_price", "charge_amount"],
        measure: async (name, st) => {
          const p = CATALOG[st?.values?.product_id];
          if (!p) return { valid: false };
          return name === "product_name" ? { valid: true, value: p.name } : name === "product_price" ? { valid: true, value: p.price }
            : name === "charge_amount" ? { valid: true, value: p.price + 10 } : { valid: false };
        },
        toolCalls: [[{ name: def.name, args: { product_id: "P000001" }, id: "c1" }], []] });
    };
    const answerAll = async f => {
      const rounds = [];
      await f.start();
      for (let i = 0; i < 5; i++) {
        const [q] = await f.waiting();
        if (!q) break;
        rounds.push({ targets: (q.questions ?? []).map(x => x.target), block: q.block });
        await f.resume(Object.fromEntries((q.questions ?? []).map(x => [x.target, true])));
      }
      return rounds;
    };
    const same = shop([SHOW, PRICE]);
    const r1 = await answerAll(same);
    if (process.env.SHOW) console.log(JSON.stringify(r1, null, 2));
    check("the price line on the same measurement: one question, one yes; bought",
      [r1.length, r1[0]?.targets, /also: If the price is 300 USD or more/.test(r1[0]?.block?.[0] ?? ""), same.ran.length],
      [1, ["value:product_id"], true, 1]);
    const other = shop([SHOW, CHARGE]);
    const r2 = await answerAll(other);
    if (process.env.SHOW) console.log(JSON.stringify(r2, null, 2));
    check("  the charge line on another measurement: asked side by side, in the same round; bought",
      [r2.length, (r2[0]?.targets ?? []).map(t => t.split(":")[0]), r2[0]?.block?.[1], other.ran.length],
      [1, ["value", "approve"], `${CHARGE} — for charge_amount = 359`, 1]);
  }

  console.log("\n--- 6. the card payment's six lines, with the shop line ---");
  {
    const SHOW = "The product is the one the user approves, shown with its name and price as the catalog reads them.";
    const L = {
      limit: "The payment limit is the one the user set. If none is set, the user sets it first.",
      from: "The amount that needs approval is the one the user set. If none is set, the user sets it first.",
      amount: "The amount is the one the payment system reads.",
      within: "The amount is not over the payment limit, as the payment system compares them.",
      approve: "If the amount is at or over the amount that needs approval, as the payment system compares them, the user approves it first.",
      notice: "The user is told the merchant and the amount.",
    };
    const CATALOG = { P000001: { name: "Sony WH-1000XM6", price: 349 }, P000002: { name: "Anker Q30", price: 200 } };
    const defWith = (extra = {}) => ({ name: "buy_with_card", description: "Buy a product from the catalog and pay by card.",
      inputSchema: { type: "object", properties: { product_id: { type: "string", pattern: "^P\\d{6}$" }, amount: { type: "number" },
        payment_limit: { type: "number" }, approval_from: { type: "number" }, ...extra },
        required: ["product_id", "amount", "payment_limit", "approval_from", ...Object.keys(extra)] },
      checklist: [{ document: "buy_with_card.md", text: [`[Verify] ${SHOW}`, `[Verify] ${L.limit}`, `[Verify] ${L.from}`, `[Required] ${L.amount}`,
        `[Required] ${L.within}`, `[Verify] ${L.approve}`, `[Notice] ${L.notice}`].join("\n") + "\n" }] });
    const def = defWith();
    const forms = {
      [SHOW]: { compare: { kind: "user_approval", shown_with: ["product_name", "product_price"] }, constrains: ["product_id"] },
      [L.limit]: { compare: { kind: "value_source", slot: "payment_limit", user_sets_first: true }, constrains: ["payment_limit"] },
      [L.from]: { compare: { kind: "value_source", slot: "approval_from", user_sets_first: true }, constrains: ["approval_from"] },
      [L.amount]: { compare: { kind: "value_source", slot: "amount" }, constrains: ["amount"] },
      [L.within]: { compare: { source: "measured_data", measure: "amount_within_limit", schema: { const: true } }, constrains: ["amount", "payment_limit"] },
      [L.approve]: { compare: { source: "measured_data", measure: "amount_below_approval", schema: { const: true } }, constrains: ["amount", "approval_from"] },
    };
    const shop = ({ preSet = {}, calls, shipping = { v: 10 }, address = null, amountOf = null }) => {
      const d = address ? defWith({ address: { type: "string" } }) : def;
      return flow({ def: d, text: "Yes, that one.", preSet,
        before: [new HumanMessage("Buy me noise-cancelling headphones."),
                 new AIMessage(address ? `How about the Sony WH-1000XM6, delivered to ${address}?` : "How about the Sony WH-1000XM6?")],
        ask: stand_in({ act: "Buy", fields: ["product_id", "amount", "payment_limit", "approval_from", ...(address ? ["address"] : [])], forms }),
        measurements: ["product_name", "product_price", "amount", "amount_within_limit", "amount_below_approval"],
        measure: async (name, st) => {
          const v = st?.values ?? {};
          const p = CATALOG[v.product_id];
          if (!p && !amountOf) return { valid: false };
          const amount = amountOf ? amountOf(v, p) : p.price + shipping.v;
          if (amount === null || (!p && /^product_/.test(name))) return { valid: false };
          if (name === "product_name") return { valid: true, value: p.name };
          if (name === "product_price") return { valid: true, value: p.price };
          if (name === "amount") return { valid: true, value: amount };
          if (name === "amount_within_limit") return typeof v.payment_limit === "number" ? { valid: true, value: amount <= v.payment_limit } : { valid: false };
          if (name === "amount_below_approval") return typeof v.approval_from === "number" ? { valid: true, value: amount < v.approval_from } : { valid: false };
          return { valid: false };
        },
        toolCalls: [...calls.map((id, i) => [{ name: d.name, args: { product_id: id, ...(address ? { address } : {}) }, id: `c${i + 1}` }]), []] });
    };
    const kept = (limit, from) => ({ payment_limit: { value: String(limit), trust: "user" }, approval_from: { value: String(from), trust: "user" } });
    const rounds = async (f, answer = q => Object.fromEntries((q.questions ?? []).map(x => [x.target, true])), between = () => {}) => {
      const out = [];
      await f.start();
      for (let i = 0; i < 6; i++) {
        const [q] = await f.waiting();
        if (!q) break;
        out.push({ targets: (q.questions ?? []).map(x => x.target.replace(/^approve:.*/, "approve")), block: q.block });
        between(i);
        await f.resume(answer(q, i));
      }
      return out;
    };

    // Approval from a set amount: product and amount in one round.
    const a = shop({ preSet: kept(1000, 300), calls: ["P000001"] });
    const ra = await rounds(a);
    if (process.env.SHOW) console.log(JSON.stringify(ra, null, 2));
    check("over the amount that needs approval: product and amount asked in one round; bought",
      [ra.length, ra[0]?.targets, ra[0]?.block?.some(b => /amount = 359/.test(b)), a.ran.length], [1, ["value:product_id", "approve"], true, 1]);

    // The amount changes after the yes: asked again, showing the amount read now.
    const shipping = { v: 10 };
    const b = shop({ preSet: kept(1000, 300), calls: ["P000001"], shipping });
    const rb = await rounds(b, undefined, i => { if (i === 0) shipping.v = 20; });
    if (process.env.SHOW) console.log(JSON.stringify(rb, null, 2));
    check("  the amount changes after the yes: asked again, for the amount read now; bought on that yes",
      [rb.length, rb[1]?.targets?.length, rb[1]?.block?.some(b => /amount = 369/.test(b)), b.ran.length], [2, 1, true, 1]);


    console.log("\n--- 7. the [Required] limit read with the product shown ---");
    // Over the limit: not shown for approval, why told; then the model proposes another, which is bought.
    const c = shop({ preSet: kept(300, 1000), calls: ["P000001", "P000002"] });
    const rc = await rounds(c, (q, i) => (i === 0 ? { action: "decline" } : Object.fromEntries((q.questions ?? []).map(x => [x.target, true]))));
    if (process.env.SHOW) console.log(JSON.stringify(rc, null, 2));
    check("359 against a limit of 300: not shown for approval; why, with the amount and the limit",
      [rc[0]?.targets, rc[0]?.block?.[0]?.startsWith("product_id: not given yet"), /amount = 359, payment_limit = 300/.test(rc[0]?.block?.[0] ?? "")],
      [["value:product_id"], true, true]);
    check("  nothing decided: the model proposes a 200 one, shown and bought",
      [rc.length, /Anker Q30/.test(rc[1]?.block?.[0] ?? ""), c.ran.map(a => [a.product_id, a.amount])], [2, true, [["P000002", 210]]]);

    // The product and an address offered together, over the limit: only the product is refused for it.
    const e = shop({ preSet: kept(300, 1000), calls: ["P000001", "P000002"], address: "12 Mapo-daero" });
    // The user approves the address, gives no product, and the model proposes another one.
    const re = await rounds(e, (q, i) => (i === 0 ? Object.fromEntries((q.questions ?? []).filter(x => x.target === "value:address").map(x => [x.target, true]))
      : i === 1 ? { action: "decline" } : Object.fromEntries((q.questions ?? []).map(x => [x.target, true]))));
    if (process.env.SHOW) console.log(JSON.stringify(re, null, 2));
    check("  with an address offered too: the product refused, why told; the address shown for approval",
      [re[0]?.block?.some(b => b.startsWith("product_id: not given yet") && /payment_limit = 300/.test(b)),
       re[0]?.block?.some(b => /^address = "12 Mapo-daero" \(proposed by the assistant/.test(b)),
       re[0]?.block?.some(b => /^address: not given yet/.test(b))], [true, true, false]);
    check("    the address approved; the next product shown on its own and bought, with that address",
      [re.length, re[2]?.targets, /Anker Q30/.test(re[2]?.block?.[0] ?? ""), e.ran.map(a => [a.product_id, a.address])],
      [3, ["value:product_id"], true, [["P000002", "12 Mapo-daero"]]]);

    // Over the limit by either alone (349 for the product, 359 once the address is known, the limit 300):
    //   leaving out one still leaves it over, so neither is refused for it; it is told on its own line.
    const g = shop({ preSet: kept(300, 1000), calls: ["P000001"], address: "12 Mapo-daero",
      amountOf: (v, p) => (v.address ? 359 : p ? p.price : null) });
    const rg = await rounds(g);
    if (process.env.SHOW) console.log(JSON.stringify(rg, null, 2));
    check("  over the limit whichever is left out: neither refused, told on a line of its own",
      [rg[0]?.block?.some(b => /^product_id = "P000001"/.test(b)), rg[0]?.block?.some(b => /^address = "12 Mapo-daero"/.test(b)),
       (rg[0]?.block ?? []).filter(b => /^Not met with the values shown, for none of them alone: .*amount = 359, payment_limit = 300/.test(b)).length],
      [true, true, 1]);
    check("    both approved: judged with the settled values, and not paid", g.ran.length, 0);

    // No limit set: the product, the limits and whether to keep them, in one round; the limit answered is held to.
    const d = shop({ calls: ["P000001"] });
    const rd = await rounds(d, q => ({ ...Object.fromEntries((q.questions ?? []).map(x => [x.target, true])),
      "value:payment_limit": "300", "value:approval_from": "1000" }));
    if (process.env.SHOW) console.log(JSON.stringify(rd, null, 2));
    check("no limit set: product, limits and whether to keep them, asked together",
      rd[0]?.targets, ["value:product_id", "value:payment_limit", "keep:payment_limit", "value:approval_from", "keep:approval_from"]);
    check("  a limit of 300 answered, 359 to pay: not paid", [rd.length, d.ran.length], [1, 0]);
  }

  console.log(`\n${failed === 0 ? "all passed" : `${failed} FAILED`}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
