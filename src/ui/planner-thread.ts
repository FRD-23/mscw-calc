// The worker's own entry point (planner-worker.ts holds the parts both threads use).

import { answer, type WorkerJob, type WorkerReply } from "./planner-worker";

self.addEventListener("message", (e: MessageEvent<WorkerJob>) => {
  const { id, ruleset, work } = e.data;
  let reply: WorkerReply;
  try { reply = { id, answer: answer(ruleset, work) }; } catch (err) { reply = { id, error: (err as Error).message }; }
  self.postMessage(reply);
});
