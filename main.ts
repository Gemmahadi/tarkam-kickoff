// TARKAM KICKOFF v2 — the hand-in program (Node 22, standard library only).
// It gathers this repository's game/ and screenshots/ into the output
// directory and writes /output/dossier.json with the vendored make.fun
// library. Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// The flow is: look the entry over first (tree walk + screenshot check),
// copy it, then build the dossier. If buildDossier refuses, the program
// prints every reason it can find itself, then buildDossier's own words.

import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, DossierError, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES, type DossierCaps } from './vendor/makefun-game.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/* The scorer's own caps: only text_max_bytes shapes the bytes; the rest
   refuse an entry the scorer would refuse — more than 4 screenshots or one
   over 256 KiB; more than 993 files in game/ or 48 MiB of game files in all,
   or a path under game/ over 1000 bytes; game/ counts beside /output's own
   1000-entry cap. */
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

const fmtNum = (v: number): string => v.toLocaleString('en-US');

type TreeEntry = { rel: string; bytes: number; dir: boolean };

/** Every file and directory under `root`, as paths relative to it. */
function walkTree(root: string): TreeEntry[] {
  const found: TreeEntry[] = [];
  const walk = (rel: string) => {
    const dir = rel === '' ? root : join(root, rel);
    let kids;
    try { kids = readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const kid of kids) {
      const relKid = rel === '' ? kid.name : `${rel}/${kid.name}`;
      const st = lstatSync(join(root, relKid));
      if (st.isDirectory()) { found.push({ rel: relKid, bytes: 0, dir: true }); walk(relKid); }
      else found.push({ rel: relKid, bytes: st.size, dir: false });
    }
  };
  walk('');
  return found;
}

/** What is wrong with the copied entry, in plain lines. */
function checkHandIn(dir: string, root: 'game' | 'app', limits: DossierCaps): string[] {
  const problems: string[] = [];
  const treeDir = join(dir, root);
  const entries = walkTree(treeDir);
  const maxEntries = limits.game_max_files ?? Infinity;
  const maxTreeBytes = limits.game_max_bytes ?? Infinity;
  const maxPathBytes = limits.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;
  if (!existsSync(treeDir) || !lstatSync(treeDir).isDirectory()) {
    problems.push(`${root}/ is missing or not a directory (a directory of static files, its index.html at its root)`);
  } else {
    const files = entries.filter((e) => !e.dir);
    const dirs = entries.filter((e) => e.dir);
    const long = entries.filter((e) => Buffer.byteLength(e.rel) > maxPathBytes);
    for (const e of long.slice(0, 5)) {
      problems.push(`dossier cap: ${root}/${e.rel} is a path of ${fmtNum(Buffer.byteLength(e.rel))} bytes (max ${fmtNum(maxPathBytes)})`);
    }
    if (long.length > 5) problems.push(`dossier cap: ... and ${fmtNum(long.length - 5)} more paths under ${root}/ over ${fmtNum(maxPathBytes)} bytes`);
    if (entries.length > maxEntries) {
      const perTop = new Map<string, number>();
      for (const e of entries) perTop.set(e.rel.split('/')[0]!, (perTop.get(e.rel.split('/')[0]!) ?? 0) + 1);
      const most = [...perTop].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([top, count]) => `${root}/${top}/ (${fmtNum(count)})`);
      problems.push(`dossier cap: ${root}/ has ${fmtNum(entries.length)} files and directories (max ${fmtNum(maxEntries)})${most.length > 0 ? `; the most in ${most.join(', ')}` : ''}`);
    }
    const total = files.reduce((sum, f) => sum + f.bytes, 0);
    if (total > maxTreeBytes) {
      const largest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((f) => `${root}/${f.rel} (${fmtNum(f.bytes)} bytes)`);
      problems.push(`dossier cap: ${root}/'s files come to ${fmtNum(total)} bytes (max ${fmtNum(maxTreeBytes)}); the largest: ${largest.join(', ')}`);
    }
    const index = files.find((f) => f.rel === 'index.html');
    if (dirs.some((d) => d.rel === 'index.html')) problems.push(`dossier: ${root}/index.html is a directory, not the page`);
    else if (index === undefined) problems.push(`dossier: ${root}/index.html is missing (the page a browser opens, at ${root}/'s root)`);
    else if (index.bytes > INDEX_HTML_MAX_BYTES) problems.push(`dossier cap: ${root}/index.html is ${fmtNum(index.bytes)} bytes (max ${fmtNum(INDEX_HTML_MAX_BYTES)})`);
    for (const e of entries) {
      if (lstatSync(join(treeDir, e.rel)).isSymbolicLink()) {
        problems.push(`dossier: ${root}/${e.rel} is a symbolic link or special file (${root}/ holds plain files and directories only)`);
      }
    }
  }

  const shotsDir = join(dir, 'screenshots');
  const maxShots = Math.min(limits.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  const maxShotBytes = Math.min(limits.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  if (!existsSync(shotsDir) || !lstatSync(shotsDir).isDirectory()) {
    problems.push('dossier: screenshots/ is missing or not a directory (it holds your PNG or JPEG screenshots, the first by name the cover)');
  } else {
    const shots = readdirSync(shotsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
    if (shots.length === 0) problems.push('dossier: screenshots/ holds no image (the first by name is the cover)');
    if (shots.length > maxShots) problems.push(`dossier cap: screenshots/ has ${fmtNum(shots.length)} files (max ${fmtNum(maxShots)}): ${shots.join(', ')}`);
    const pngHead = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const name of shots) {
      const path = join(shotsDir, name);
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
        problems.push(`dossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
      }
      if (lstatSync(path).size > maxShotBytes) {
        problems.push(`dossier cap: screenshots/${name} is ${fmtNum(lstatSync(path).size)} bytes (max ${fmtNum(maxShotBytes)})`);
      }
      const head = Buffer.alloc(8);
      const fd = openSync(path, 'r');
      try { readSync(fd, head, 0, 8, 0); } finally { closeSync(fd); }
      if (!head.equals(pngHead) && !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) {
        problems.push(`dossier: screenshots/${name} is neither a PNG nor a JPEG (screenshots/ holds only the images: keep a file such as shots.json beside it)`);
      }
    }
  }
  return problems;
}

/** What main.ts prints on stderr when buildDossier refuses: every reason it found, then buildDossier's own words. */
function refusalLines(dir: string, root: 'game' | 'app', limits: DossierCaps, err: Error): string {
  let found: string[] = [];
  try { found = checkHandIn(dir, root, limits); } catch { /* buildDossier's own words below still name what it refused */ }
  if (found.length === 0) return `main.ts: no dossier.json written: ${err.message}`;
  return [
    `main.ts: no dossier.json written: buildDossier refuses this entry (${found.length === 1 ? '1 reason' : `${found.length} reasons`}):`,
    ...found.map((line) => `  ${line}`),
    `(buildDossier stopped at the first it met: ${err.message})`,
  ].join('\n');
}

/** One line about what was handed in, for the log. */
function handInSummary(dir: string): string {
  const gameFiles = walkTree(join(dir, 'game')).filter((e) => !e.dir);
  const gameBytes = gameFiles.reduce((sum, f) => sum + f.bytes, 0);
  const shots = existsSync(join(dir, 'screenshots'))
    ? readdirSync(join(dir, 'screenshots'), { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => e.name).sort()
    : [];
  return `main.ts: handed in game/ (${fmtNum(gameFiles.length)} files, ${fmtNum(gameBytes)} bytes) and screenshots/ (${shots.join(', ') || 'none'})`;
}

/* Look the entry over before copying anything: a refused hand-in should
   say so up front instead of copying first and failing at the dossier. */
const earlyProblems = checkHandIn(repoRoot, 'game', caps);
if (earlyProblems.length > 0) {
  console.error([
    `main.ts: no dossier.json written: this entry fails its own checks (${earlyProblems.length === 1 ? '1 reason' : `${earlyProblems.length} reasons`}):`,
    ...earlyProblems.map((line) => `  ${line}`),
  ].join('\n'));
  process.exitCode = 1;
} else {
  mkdirSync(outDir, { recursive: true });
  cpSync(join(repoRoot, 'game'), join(outDir, 'game'), { recursive: true });
  mkdirSync(join(outDir, 'screenshots'), { recursive: true });
  if (existsSync(join(repoRoot, 'screenshots'))) cpSync(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'), { recursive: true });

  try {
    writeFileSync(join(outDir, 'dossier.json'), buildDossier(outDir, caps));
    console.log(handInSummary(outDir));
  } catch (err) {
    if (!(err instanceof DossierError)) throw err;
    console.error(refusalLines(outDir, 'game', caps, err));
    process.exitCode = 1;
  }
}
