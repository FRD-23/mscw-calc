// Works out scroll plans off the main thread, so typing and scrolling stay smooth.

import { getRuleset, needReport, planReport, type NeedJob, type NeedReport, type PlanJob, type PlanReport } from "../engine";

/** One question: a plan, or what each number of casts would take. */
export type Work = { type: "plan"; job: PlanJob } | { type: "needs"; job: NeedJob };
export type Answer = PlanReport | NeedReport | null;
export interface WorkerJob { id: number; ruleset: string; work: Work }
export interface WorkerReply { id: number; answer?: Answer; error?: string }

export function answer(ruleset: string, work: Work): Answer {
  const rs = getRuleset(ruleset);
  return work.type === "plan" ? planReport(work.job, rs) : needReport(work.job, rs);
}
