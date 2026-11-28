export const DEFAULT_DRINKING_RULES = Object.freeze({
  sipValue: 500,
  shotValue: 10000,
  finishValue: 7500,
  finishEnabled: false,
  offerMarkup: 25,
  offerEscalationEnabled: true,
  offerEscalationMultiplier: 200,
});

export const DRINK_ESCALATION_RANGE = { min: 125, max: 1000 };

export const DRINK_UNITS = [
  { id: "sip", label: "Sip", plural: "sips", valueKey: "sipValue" },
  { id: "shot", label: "Shot", plural: "shots", valueKey: "shotValue" },
  { id: "finish", label: "Finish drink", valueKey: "finishValue" },
];

export function drinkVerificationBot(players) {
  return players.find(
    (player) => player.bot && player.connected && !player.left,
  );
}

export function drinkUnits(rules) {
  return rules.finishEnabled ? DRINK_UNITS : DRINK_UNITS.slice(0, 2);
}

export function drinkPrice(rules, unit, kind) {
  const option = drinkUnits(rules).find((entry) => entry.id === unit);
  if (!option) return null;
  const value = rules[option.valueKey];
  if (kind === "credit") return value;
  return Math.round((value * (100 + rules.offerMarkup)) / 100);
}

function validOfferMultiplier(value) {
  return (
    Number.isSafeInteger(value) &&
    value >= DRINK_ESCALATION_RANGE.min &&
    value <= DRINK_ESCALATION_RANGE.max
  );
}

function offerFactor(rules) {
  if (rules.offerEscalationEnabled === false) return 1;
  const multiplier = rules.offerEscalationMultiplier;
  return (
    (validOfferMultiplier(multiplier)
      ? multiplier
      : DEFAULT_DRINKING_RULES.offerEscalationMultiplier) / 100
  );
}

function* scaledOfferPrices(base, factor, sent) {
  for (let index = sent; ; index++) {
    const price = Math.round(base * factor ** index);
    if (!Number.isSafeInteger(price)) return;
    yield price;
  }
}

export function offeredDrinkCount(recipient, unit) {
  const sent = recipient?.drinkOfferCounts?.[unit];
  return Number.isSafeInteger(sent) && sent >= 0 ? sent : 0;
}

export function drinkOfferCost(rules, unit, quantity, recipient) {
  const base = drinkPrice(rules, unit, "offer");
  if (
    !Number.isSafeInteger(base) ||
    base < 1 ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    (unit === "finish" && quantity !== 1)
  )
    return null;
  const factor = offerFactor(rules);
  if (factor === 1) {
    const amount = base * quantity;
    return Number.isSafeInteger(amount) ? amount : null;
  }
  let total = 0;
  for (const price of scaledOfferPrices(
    base,
    factor,
    offeredDrinkCount(recipient, unit),
  )) {
    total += price;
    if (!Number.isSafeInteger(total)) return null;
    if (--quantity === 0) return total;
  }
  return null;
}

export function drinkOfferLimit(rules, unit, budget, recipient) {
  const base = drinkPrice(rules, unit, "offer");
  if (!Number.isSafeInteger(base) || base < 1 || budget < base) return 0;
  const factor = offerFactor(rules);
  if (factor === 1) return unit === "finish" ? 1 : Math.floor(budget / base);
  let count = 0;
  for (const price of scaledOfferPrices(
    base,
    factor,
    offeredDrinkCount(recipient, unit),
  )) {
    if (price > budget) break;
    budget -= price;
    count++;
    if (unit === "finish") break;
  }
  return count;
}

export function drinkDescription(unit, quantity) {
  const option = DRINK_UNITS.find((entry) => entry.id === unit);
  if (unit === "finish") return "finish the drink";
  return `${quantity} ${quantity === 1 ? option.label.toLowerCase() : option.plural}`;
}

export function botDrinkLoadAfter(load, unit, quantity) {
  const weight = { sip: 1, shot: 4, finish: 6 }[unit] ?? 0;
  return Math.min(60, (load ?? 0) + weight * quantity);
}

export function validDrinkingRules(rules) {
  return (
    rules !== null &&
    typeof rules === "object" &&
    DRINK_UNITS.every(
      ({ valueKey }) =>
        Number.isSafeInteger(rules[valueKey]) &&
        rules[valueKey] >= 100 &&
        rules[valueKey] <= 100000000,
    ) &&
    typeof rules.finishEnabled === "boolean" &&
    Number.isSafeInteger(rules.offerMarkup) &&
    rules.offerMarkup >= 0 &&
    rules.offerMarkup <= 1000 &&
    typeof rules.offerEscalationEnabled === "boolean" &&
    validOfferMultiplier(rules.offerEscalationMultiplier)
  );
}
