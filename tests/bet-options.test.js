import test from "node:test";
import assert from "node:assert/strict";
import { validBetChoices } from "../src/bet-options.js";
import * as game from "../src/game.js";
const setup = () => {
  const s = game.createState("QUICK");
  const p = game.join(s, "A");
  game.configure(s, p.id, { rollCooldownSeconds: 0 }); // Immediate rolls for this isolated fixture.
  game.start(s, p.id);
  return { s, p };
};
test("place six offers explicit legal neighbors rather than silently rounding", () => {
  const { s, p } = setup();
  const row = game.catalogue(s, p).find((b) => b.id === "place-6");
  assert.deepEqual(validBetChoices(row, 1000, p), {
    minimum: 600,
    step: 600,
    maximum: 99600,
    requested: 1000,
    valid: false,
    lower: 600,
    upper: 1200,
    quick: [600, 1200, 3000],
    reason: "This bet needs a different chip increment.",
  });
  assert.equal(validBetChoices(row, 500, p).lower, null);
  assert.equal(validBetChoices(row, 500, p).upper, 600);
});
test("quick amounts fit actual bank and ruleset increments", () => {
  const { s, p } = setup();
  s.config.mode = "crapless";
  p.bank = 1300;
  const row = game.catalogue(s, p).find((b) => b.id === "place-3");
  const choices = validBetChoices(row, 1500, p);
  assert.equal(choices.lower, 1200);
  assert.equal(choices.upper, null);
  for (const n of choices.quick)
    assert(n >= row.minimum && n % row.quantum === 0 && n <= p.bank);
});
test("remaining odds limit includes odds already on the board", () => {
  const { s, p } = setup();
  game.place(s, p.id, "pass", 500);
  game.beginRoll(s, p.id);
  game.finishRoll(s, [3, 3]);
  let row = game.catalogue(s, p).find((b) => b.parent);
  game.place(s, p.id, row.id, 1000);
  row = game.catalogue(s, p).find((b) => b.parent);
  const choices = validBetChoices(row, 900, p);
  assert.equal(choices.maximum, 500);
  assert.equal(choices.lower, 500);
  assert.equal(choices.upper, null);
  assert(choices.quick.every((n) => n <= 500));
});
test("unavailable bets and banks below minimum offer no misleading quick bet", () => {
  const { s, p } = setup();
  let row = game.catalogue(s, p).find((b) => b.id === "come");
  assert.deepEqual(validBetChoices(row, 500, p).quick, []);
  row = game.catalogue(s, p).find((b) => b.id === "place-6");
  p.bank = 500;
  assert.equal(validBetChoices(row, 100, p).upper, null);
  assert.deepEqual(validBetChoices(row, 100, p).quick, []);
});
test("doubling adds one matching stake to the selected wager", () => {
  const { s, p } = setup();
  game.place(s, p.id, "place-6", 1200);
  const [wager] = p.bets;
  game.doubleBet(s, p.id, wager.id, 1200);
  assert.deepEqual(p.bets, [wager]);
  assert.equal(wager.amount, 2400);
  assert.equal(p.bank, 97600);
  assert.throws(() => game.doubleBet(s, p.id, wager.id, 1200), /bet changed/);
  assert.equal(wager.amount, 2400);
  p.bank = 1200;
  assert.throws(() => game.doubleBet(s, p.id, wager.id, 2400), /not enough/i);
});

test("doubling keeps established line bets and their odds separate", () => {
  const { s, p } = setup();
  game.place(s, p.id, "pass", 500);
  const [line] = p.bets;
  game.beginRoll(s, p.id);
  game.finishRoll(s, [3, 3]);
  game.place(s, p.id, "come", 500);
  const come = p.bets.find((bet) => bet.type === "come");
  game.beginRoll(s, p.id);
  game.finishRoll(s, [2, 3]);
  assert.throws(() => game.doubleBet(s, p.id, come.id, 500), /locked/);
  assert.throws(() => game.doubleBet(s, p.id, line.id, 500), /locked/);
  game.place(s, p.id, `odds:${line.id}`, 500);
  const odds = p.bets.find((bet) => bet.parent === line.id);
  game.doubleBet(s, p.id, odds.id, 500);
  assert.equal(odds.amount, 1000);
  assert.equal(line.amount, 500);
  assert.equal(p.bets.filter((bet) => bet.type === "come").length, 1);
  assert.throws(() => game.doubleBet(s, p.id, odds.id, 1000), /limited to/);
});
