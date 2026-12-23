// Local synthetic cost only: no model or live task is invoked.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createTrace, replay, readTrace } from "../src/telemetry.js";
import { dispatchReason } from "../src/supervisor.js";
const dir = mkdtempSync(join(tmpdir(), "vigil-benchmark-"));
const n = 500;
const inputs = {paused:false,review:false,pending:1,permits:1,running:1,maxWorkers:4,known:true,
  timeBudget:120,requiredSec:90,tokenBudget:2000,requiredTokens:1000};
const jobs = {running:[{id:"job",agentId:"worker",status:"running",type:"task",startTime:1}],recent:[]};
try {
  let start = performance.now();
  for(let i=0;i<n;i++) dispatchReason(inputs);
  const baselineMs = performance.now()-start;
  const trace = createTrace(join(dir,"programme"));
  const samples = [];
  for(let i=0;i<n;i++) {
    start = performance.now();
    trace.append({kind:"decision",at:i,inputs,proposed:dispatchReason(inputs),actual:"allowed",
      worker:trace.project.opaque("worker"),jobs:trace.project.snapshot(jobs)});
    samples.push(performance.now()-start);
  }
  trace.close();
  start = performance.now();
  const result = replay(readTrace(trace.file));
  const replayMs = performance.now()-start;
  samples.sort((a,b)=>a-b);
  console.log(JSON.stringify({ mode:"synthetic-local", n, baselineMs, recordTotalMs:samples.reduce((a,b)=>a+b,0),
    recordP50Ms:samples[Math.floor(n*.5)],recordP95Ms:samples[Math.floor(n*.95)],replayMs,
    replayMismatches:result.decisions.filter(d=>!d.match).length,falseHolds:null },null,2));
} finally { rmSync(dir,{recursive:true,force:true}); }
