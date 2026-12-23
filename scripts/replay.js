import { readTrace, replay } from "../src/telemetry.js";
if (process.argv.length !== 3) throw new Error("Usage: npm run replay -- /private/trace.jsonl");
console.log(JSON.stringify(replay(readTrace(process.argv[2])), null, 2));
