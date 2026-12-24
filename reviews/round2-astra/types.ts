import { defineElastic, register, counter, type Shape } from "../src/index.js";
const fields: Shape={owner:register(""),votes:counter()};
defineElastic({
  name:"Types",
  state:fields,
  // @ts-expect-error a promise is not a synchronous initializer
  async create(){ await Promise.resolve(); },
  methods:({merge,exclusive})=>({
    // @ts-expect-error a merge cannot set a register
    claim:merge(s=>s.owner.set("me")),
    // @ts-expect-error a merge cannot demand exact values
    votes:merge(s=>s.votes.value()),
    // @ts-expect-error async exclusive hidden behind void
    bad:exclusive<unknown,void>(async ()=>{await Promise.resolve()}),
  })
});
defineElastic({
  name:"Typed",
  state:{v:register({n:1})},create(){},
  methods:({read,exclusive})=>({
    // @ts-expect-error a value read from state is read-only
    change:read(s=>++s.v.peek().n),
    // @ts-expect-error an explicitly widened result must not admit async
    wait:exclusive<unknown,unknown>(async ()=>1),
  })
});
