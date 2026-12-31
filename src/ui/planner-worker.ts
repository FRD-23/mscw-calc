// Works out scroll plans off the main thread, so typing and scrolling stay smooth.

import { getRuleset, planReport, type PlanJob, type PlanReport } from "../engine";

export interface WorkerJob { id: number; ruleset: string; job: PlanJob }
export interface WorkerReply { id: number; report?: PlanReport | null; error?: string }

self.addEventListener("message", (e: MessageEvent<WorkerJob>) => {
  const { id, ruleset, job } = e.data;
  let reply: WorkerReply;
  try { reply = { id, report: planReport(job, getRuleset(ruleset)) }; } catch (err) { reply = { id, error: (err as Error).message }; }
  self.postMessage(reply);
});
