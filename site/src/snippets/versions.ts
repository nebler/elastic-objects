import { counter, defineElastic, log, register } from "@elastic-objects/runtime";

export const ShopV1 = defineElastic({
  name: "Shop",
  state: { orders: counter(), motto: register("open"), debug: log<string>() },
  create() {},
  methods: ({ merge }) => ({
    order: merge((s) => s.orders.add(1)),
  }),
});

// Adding a field or a method needs nothing.
export const ShopV2 = defineElastic({
  name: "Shop",
  state: { orders: counter(), motto: register("open"), debug: log<string>(), gifts: counter() },
  create() {},
  methods: ({ merge }) => ({
    order: merge((s) => s.orders.add(1)),
    gift: merge((s) => s.gifts.add(1)),
  }),
});

// Renaming or removing one needs a new version.
export const ShopV3 = defineElastic({
  name: "Shop",
  version: 2,
  renamed: { slogan: "motto" },
  removed: ["debug"],
  state: { orders: counter(), slogan: register("open"), gifts: counter() },
  create() {},
  methods: ({ merge }) => ({
    order: merge((s) => s.orders.add(1)),
    gift: merge((s) => s.gifts.add(1)),
  }),
});
