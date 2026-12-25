# Bakery pantry

A bakery chain bakes from one shared pantry of flour and eggs. Shops in three regions order from it all day, and deliveries top it up. A shop that is told "yes" starts baking at once, so a yes must be good.

| operation | arguments | answer |
|---|---|---|
| `bake` | `{ flour, eggs }` (grams; pieces) | `{ ok: true }` if both were set aside, `{ ok: false }` if there is not enough of one of them. Then nothing is set aside |
| `deliver` | `{ flour, eggs }` | `{ ok: true }`: this much was added |
| `pantry` (read) | `{}` | `{ flour, eggs }`: what is left |

Created with `{ flour, eggs }`, for example `{ flour: 60000, eggs: 900 }`. A bake takes 50 to 300 g of flour and 1 to 4 eggs.

**Must always hold**
1. Every bake that was told `ok: true` can be made from what was there at the start and what was delivered. Of neither ingredient is more promised than there is.
2. When things have calmed down, `pantry` shows exactly what is left: start, plus deliveries, minus the bakes that were told yes.

**Also needed**
- `bake` answers within 50 ms (median, in every region) while there is plenty in the pantry. `pantry` within 30 ms. `deliver` within 1.5 s.
- Do not turn shops away while there is plenty. When things are calm, everything in the pantry can be used up from any region.
