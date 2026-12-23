import { recommend } from "./planner.js";
import { readPlan } from "./files.js";

try {
  const [path, time, context, ...extra] = process.argv.slice(2);
  if (!path || !/^\d+$/.test(time) || !/^\d+$/.test(context) || extra.length) {
    throw new Error("Usage: node src/preview.js PLAN.json SECONDS FREE_TOKENS");
  }
  const plan = readPlan(process.cwd(), path);
  console.log(JSON.stringify(recommend(plan, { remainingSec: +time, remainingTokens: +context }), null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
