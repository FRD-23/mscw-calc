#!/usr/bin/env node
// GitHub turns off scheduled workflows in a public repo after 60 days without
// activity. If the last commit is older than 45 days, write a heartbeat file so
// the workflow's next commit keeps the schedule alive.
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const DAYS = 45;
let last = 0;
try {
  last = Number(execSync("git log -1 --format=%ct", { encoding: "utf8" }).trim()) * 1000;
} catch {
  last = 0;
}
const ageDays = (Date.now() - last) / 86400000;
if (ageDays > DAYS) {
  writeFileSync("data/heartbeat.txt", `Keepalive ${new Date().toISOString()} (last commit ${Math.floor(ageDays)} days ago)\n`);
  console.log(`[heartbeat] wrote data/heartbeat.txt (${Math.floor(ageDays)} days since last commit)`);
} else {
  console.log(`[heartbeat] last commit ${Math.floor(ageDays)} days ago, nothing to do`);
}
