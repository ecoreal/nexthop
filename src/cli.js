#!/usr/bin/env node
// nexthop — pass the baton between AI coding CLIs.

import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import process from "node:process";

import { listSessions, pickSession, ADAPTERS } from "./sessions.js";
import { buildHandoffMd, resumeHints } from "./handoff.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");
const home = os.homedir();

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;

function usage(code = 0) {
  console.log(`⏭  nexthop v${pkg.version} — pass the baton between AI coding CLIs

Usage:
  nexthop                       list every session that can be handed off (default command)
  nexthop list [options]        same as above
  nexthop handoff [options]     write a HANDOFF.md from a session (default: newest session for this directory)
  nexthop show <session>        print the extraction for one session

handoff options:
  --from <cli>      pick only from one CLI (claude-code | codex)
  --cwd <dir>       match sessions that ran in this directory (default: current directory)
  --session <id>    pick by session id or file-name fragment
  --out <file>      output file (default ./HANDOFF.md)
  --force           overwrite the output file if it exists
  --json            JSON output for list/show

General options:
  --no-color        plain text
  -h, --help        show this help
  -v, --version     print the version

Source sessions are read-only. The only file nexthop writes is the HANDOFF.md you name.`);
  process.exit(code);
}

function parseArgv(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") usage(0);
    if (a === "-v" || a === "--version") {
      console.log(pkg.version);
      process.exit(0);
    }
    if (a === "--json") flags.json = true;
    else if (a === "--no-color") flags.color = false;
    else if (a === "--force") flags.force = true;
    else if (a === "--home") flags.home = argv[++i];
    else if (a === "--from") flags.from = argv[++i];
    else if (a === "--cwd") flags.cwd = argv[++i];
    else if (a === "--session") flags.session = argv[++i];
    else if (a === "--out") flags.out = argv[++i];
    else if (a === "--limit") flags.limit = Number(argv[++i]);
    else if (a.startsWith("--")) {
      console.error(`nexthop: unknown option ${a}`);
      usage(1);
    } else flags._.push(a);
  }
  return flags;
}

function fmtTime(t) {
  return t ? String(t).slice(0, 16).replace("T", " ") : "—";
}

function cmdList(flags) {
  const sessions = listSessions({ home: flags.home, limit: flags.limit || 50 });
  if (flags.json) {
    console.log(JSON.stringify(sessions, null, 2));
    return;
  }
  if (!sessions.length) {
    console.log("⏭ no sessions found — do some work with claude or codex first, then come back to hand it off.");
    return;
  }
  const cwd = path.resolve(flags.cwd || process.cwd());
  console.log(bold(`⏭ nexthop · ${sessions.length} sessions ready to hand off`));
  console.log(dim(`   ${Object.values(ADAPTERS).map((a) => a.label).join(" · ")} · newest first`));
  console.log("");
  for (const s of sessions.slice(0, flags.limit || 50)) {
    const here = path.resolve(s.cwd || "") === cwd ? green("●") : dim("·");
    console.log(
      `  ${here} ${pad(fmtTime(s.lastAt), 17)} ${pad(s.label, 13)} ${pad(String(s.turns), 4)} turns  ${clip(s.title || s.firstUser, 56)}`,
    );
    console.log(dim(`  ${" ".repeat(22)}cwd: ${s.cwd || "?"} · id: ${s.sessionId.slice(0, 12)}`));
  }
  console.log("");
  console.log(dim("  hand off: nexthop handoff [--from claude-code|codex] [--cwd <dir>]"));
}

function clip(s, n) {
  s = String(s ?? "").replace(/\n/g, " ");
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}
function pad(s, n) {
  s = String(s ?? "");
  return s + " ".repeat(Math.max(0, n - s.length));
}

function cmdHandoff(flags) {
  const sessions = listSessions({ home: flags.home, limit: 300 });
  if (!sessions.length) {
    console.error("⏭ no sessions to hand off.");
    process.exitCode = 1;
    return;
  }
  const cwd = path.resolve(flags.cwd || process.cwd());
  const { picked, matches, cwdMatch } = pickSession(sessions, {
    cli: flags.from,
    cwd,
    session: flags.session,
  });
  if (!picked) {
    console.error("⏭ no matching session (try --from or --session).");
    process.exitCode = 1;
    return;
  }
  const color = flags.color !== false && process.stdout.isTTY;
  const b = (s) => (color ? bold(s) : s);
  console.log(
    `⏭ picked ${b(picked.label)} session ${dim(picked.sessionId.slice(0, 12))}` +
      (cwdMatch ? green(" · cwd matches") : dim(` · newest of ${matches} candidates (narrow with --cwd/--session)`)),
  );
  console.log(dim(`   ${clip(picked.title || picked.firstUser, 70)}`));

  const outPath = path.resolve(flags.out || "HANDOFF.md");
  if (fs.existsSync(outPath) && !flags.force) {
    console.error(`✗ ${outPath} already exists — add --force to overwrite, or --out to pick another file.`);
    process.exitCode = 1;
    return;
  }
  fs.writeFileSync(outPath, buildHandoffMd(picked, { cwd }) + "\n");
  console.log(`✓ HANDOFF.md → ${outPath}`);
  console.log("");
  console.log(b("  How the next agent picks it up:"));
  for (const h of resumeHints(picked)) console.log(`    ${h}`);
  console.log("");
  console.log(dim("  Note: HANDOFF.md is a heuristic summary — check the files it lists before relying on it."));
}

function cmdShow(target, flags) {
  const sessions = listSessions({ home: flags.home, limit: 300 });
  const { picked } = pickSession(sessions, { session: target });
  if (!picked) {
    console.error(`⏭ no session matches "${target}".`);
    process.exitCode = 1;
    return;
  }
  if (flags.json) {
    console.log(JSON.stringify(picked, null, 2));
    return;
  }
  console.log(buildHandoffMd(picked, { cwd: picked.cwd }));
}

const flags = parseArgv(process.argv.slice(2));
const cmd = flags._[0] || "list";
try {
  if (cmd === "list") cmdList(flags);
  else if (cmd === "handoff") cmdHandoff(flags);
  else if (cmd === "show") cmdShow(flags._[1], flags);
  else usage(1);
} catch (e) {
  console.error(`nexthop: ${e.message}`);
  process.exitCode = 1;
}
