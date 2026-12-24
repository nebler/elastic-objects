# Dashboard

Vite and vanilla TypeScript, with no runtime dependencies. It shows a Durable Object and an elastic object side by side under the same load.

- **Story** plays a scripted sequence with captions, then a scorecard. Each beat steers the real crowd and waits for the backend to report what the caption says. If that does not happen in time, the caption does not claim it. If the backend stops answering, the story stops.
- **Break it yourself** has the manual controls.

Both sides share one scale. The footer says what is real and what is modelled, and warns when this computer is the bottleneck or the backend is the mock.

`npm run showcase` in `demo/` builds and serves it. To work on it:

```sh
cd demo && npm run showcase                                         # the backends
cd demo/dashboard && npm run dev                                    # http://localhost:5173, proxied to them
```

`?api=http://host:port` and `?control=http://host:port/control` point it at other backends.

| file | contents |
|---|---|
| `src/story.ts` | the beats: captions, crowd changes, and what each one waits for |
| `src/main.ts` | polling, modes, controls, the footer, the scorecard |
| `src/pane.ts` | one side: numbers, the load bar, events |
| `src/map.ts` | the SVG map: copies, leader, ticket shares, borrowing, the crowd |
| `src/world.ts` | continent outlines, projection, dot grid |
| `src/chart.ts` | the canvas chart |
| `src/api.ts` | types and calls for `/api` and `/control` |
| `src/style.css` | the docs site's palette and typefaces |
