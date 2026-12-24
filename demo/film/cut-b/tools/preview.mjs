import "./build.mjs";
import { serve } from "./serve.mjs";
const port = Number(process.env.PORT ?? 8850); await serve(port); console.log(`http://localhost:${port}   space plays, arrows step a frame, shift+arrows a second`);
