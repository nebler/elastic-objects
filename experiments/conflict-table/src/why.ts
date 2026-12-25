/** Written by hand after looking at each difference between the label and the table. */
const sees = "Must be exclusive. `sees` changes only how much it has heard when it runs. No rule of the object says how much it must hear.";
const central = "Takes and puts only: the same step is a merge in the product's object. Central on purpose, as a baseline.";
const wrong = "Decides from a peek. Wrong on purpose, and its author says so.";
export const WHY: Record<string, string> = {
  "Allowance.page": "Writes nothing. An exporter pages, then calls `forget`, so it relies on complete pages. That is not written as a rule.",
  "Allowance.reserve": "Stamps the hold with the refill period that this copy knows. Just after a period ends the stamp can be old, which no order gives. The books still balance. One node can leave such a hold too, if nobody has begun the new period yet, and the author's comment allows it.",
  "Naive (baseline).check": "Writes nothing. The real rule, spend below limit, is not stated, and this object breaks it even with one leader.",
  "Naive (baseline).checkEstimate": "As `check`.",
  "Central (baseline).reserve": central,
  "Central (baseline).settle": central,
  "Reactions.close": "Every caller writes the same value. Only the field forces the leader: `max()` would do.",
  "Bucket.refill": sees,
  "Budget, site.refill": sees,
  "Poll.closeExact": sees,
  "SpendBudget.settle": sees,
  "SpendBudget.sweep": sees,
  "SpendBudget.refill": sees,
  "TripDoc.lock": "Every caller writes the same value. The wish is that nobody adds a todo once `lock` has returned. No rule says so.",
  "Budget, failover spike.refuse": "Writes nothing. A test method that must ask the leader.",
  "PromoWrong.claim": wrong,
  "ReactionsWrong.react": wrong,
  "OnePerUser, wrong.buy": wrong,
  "Allowance, benchmark.settle": "A real mistake. `take` may say no while another copy's returned units are on their way, and `settle` writes that no down as `overrun`, for ever.",
};
