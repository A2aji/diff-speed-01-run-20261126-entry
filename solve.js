// Fast exact drop-in for makefun-diff 1.0.0 (MIT).
//
// run(input) returns make.fun's own patch of { old, new }, byte-identical to
// makefun-diff 1.0.0, as one JSON string. The rule, from the competition spec:
// a text is cut after every "\n" (a "\r" is part of its line); a last line with
// no "\n" is a line too. The common prefix of lines is kept, then the common
// suffix of the lines left. Between them, Myers's greedy search: for d edits
// and each diagonal k = x - y, the furthest point a path of d edits reaches on
// k is one old line past the furthest (d-1)-point on diagonal k - 1 (a
// deletion) or one new line past the furthest (d-1)-point on diagonal k + 1
// (an insertion), whichever lies further into the old text, and the deletion
// when both reach the same point; a move past the end of either text is no
// candidate; every run of lines equal in both is followed as far as it goes.
// The first path to reach both ends is the script. The patch then lists the
// change runs (deletions before insertions), grouped into hunks with up to 3
// kept lines before and after each run, runs at most 6 kept lines apart
// sharing a hunk; a line that ends its text with no newline is written with
// one and followed by a line "%".
//
// Speed comes from three changes over the reference: lines are interned to
// integer ids once (so every comparison is an int compare), the search keeps
// the furthest-x of every diagonal of every depth in one flat triangular
// Int32Array (no per-step object, no linked list), and the script is rebuilt
// by walking that table backwards with the same tie-break the search used.
// Nothing about the script is approximated: the table is the search's own
// record, so the rebuilt path is the search's path.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/**
 * The edit runs of the middle slices A (n lines) into B (m lines), as
 * [kind, count] in order, kind 0 kept, 1 deleted, 2 inserted. This is the
 * reference's greedy search, run on integer ids, with its table kept so the
 * path can be rebuilt exactly.
 *
 * The table is one flat triangular Int32Array, kept across calls: row d holds
 * 2d + 1 entries, so (D + 1)^2 entries hold every depth up to D. It is never
 * cleared: every slot the search reads was written earlier in the same run
 * (each row is written whole before the next row reads it), so stale entries
 * in rows past the run's depth are never seen.
 */
let hist = new Int32Array(0);
let histCap = -1;

function editRuns(A, B, n, m) {
  // hist[d*d + (k + d)] is the furthest old-lines-consumed x of depth d on
  // diagonal k, after its snake; -1 where no path of d edits reaches k.
  if (histCap < 0) {
    histCap = 2048;
    hist = new Int32Array((histCap + 1) * (histCap + 1));
  }

  // Depth 0: the snake from the first lines.
  let x = 0;
  while (x < n && x < m && A[x] === B[x]) x++;
  hist[0] = x;
  let D = -1;
  let kEnd = 0;
  if (x >= n && x >= m) {
    D = 0;
  } else {
    for (let d = 1; D < 0; d++) {
      if (d > histCap) {
        const ncap = histCap * 2;
        const nh = new Int32Array((ncap + 1) * (ncap + 1));
        for (let dd = 0; dd <= histCap; dd++) nh.set(hist.subarray(dd * dd, dd * dd + 2 * dd + 1), dd * dd);
        hist = nh;
        histCap = ncap;
      }
      const base = d * d;
      const prevBase = (d - 1) * (d - 1);
      // Running slots: row d's slot for k, and row d - 1's slots for k - 1
      // (the deletion's path) and k + 1 (the insertion's path); k steps by
      // 2, so each slot steps by 2.
      let stIdx = base;
      let rmIdx = prevBase - 2;
      let adIdx = prevBase;
      for (let k = -d; k <= d; k += 2, stIdx += 2, rmIdx += 2, adIdx += 2) {
        // The (d-1)-points: deletion's from k - 1, insertion's from k + 1.
        // A diagonal outside the previous row's range has no path there.
        const rm = k > -d ? hist[rmIdx] : -1;
        const ad = k < d ? hist[adIdx] : -1;
        const canR = rm !== -1 && rm < n;
        const canA = ad !== -1 && ad - k <= m;
        if (!canR && !canA) {
          hist[stIdx] = -1;
          continue;
        }
        // The candidate further into the old text; the deletion on a tie.
        const byDel = canR ? rm + 1 : -2;
        const byIns = canA ? ad : -2;
        let xx = byDel >= byIns ? byDel : byIns;
        let y = xx - k;
        // Follow every run of lines equal in both as far as it goes.
        while (xx < n && y < m && A[xx] === B[y]) {
          xx++;
          y++;
        }
        hist[stIdx] = xx;
        if (xx >= n && y >= m) {
          D = d;
          kEnd = k;
          break;
        }
      }
    }
  }

  // Rebuild the path backwards from the depth and diagonal that reached
  // both ends. At each depth the pre-snake point comes from the same
  // (d-1)-points the search chose between, so the rebuilt path is the
  // search's path, not merely a shortest one. Runs are collected in reverse
  // and merged where the same kind follows itself.
  const rev = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  let k = kEnd;
  let px = hist[D * D + kEnd + D];
  for (let d = D; d >= 1; d--) {
    const prevBase = (d - 1) * (d - 1);
    const rm = k > -d ? hist[prevBase + k + d - 2] : -1;
    const ad = k < d ? hist[prevBase + k + d] : -1;
    const canR = rm !== -1 && rm < n;
    const canA = ad !== -1 && ad - k <= m;
    const byDel = canR ? rm + 1 : -2;
    const byIns = canA ? ad : -2;
    if (byDel >= byIns) {
      // The deletion's pre-snake point, one old line past the (d-1)-point.
      push(KEEP, px - byDel);
      push(DELETE, 1);
      px = rm;
      k = k - 1;
    } else {
      // The insertion's pre-snake point, one new line past the (d-1)-point.
      push(KEEP, px - byIns);
      push(INSERT, 1);
      px = ad;
      k = k + 1;
    }
  }
  // Depth 0's snake, from the first lines to its furthest point.
  push(KEEP, px);
  rev.reverse();
  return rev;
}

/** make.fun's own patch of input.old into input.new (the header rule). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  const a = tokenize(oldText);
  const b = tokenize(newText);
  const n = a.length;
  const m = b.length;

  // Identical texts are the first line alone.
  if (oldText === newText) {
    return `${FORMAT} old=${n} new=${m} hunks=0 deleted=0 inserted=0\n`;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  // Intern the lines between them, once, so the search compares integers.
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const ids = new Map();
  let nextId = 1;
  const A = new Int32Array(midN);
  const B = new Int32Array(midM);
  for (let i = 0; i < midN; i++) {
    const line = a[prefix + i];
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    A[i] = id;
  }
  for (let i = 0; i < midM; i++) {
    const line = b[prefix + i];
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    B[i] = id;
  }

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  if (midN > 0 || midM > 0) {
    const mid = editRuns(A, B, midN, midM);
    for (const r of mid) {
      const last = runs[runs.length - 1];
      if (last !== undefined && last[0] === r[0]) last[1] += r[1];
      else runs.push(r);
    }
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === KEEP) last[1] += suffix;
    else runs.push([KEEP, suffix]);
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r[0] === KEEP) {
      o += r[1];
      p += r[1];
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r[0] === DELETE) {
      c.dels += r[1];
      o += r[1];
      deleted += r[1];
    } else {
      c.ins += r[1];
      p += r[1];
      inserted += r[1];
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none.
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const line = a[at];
        out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = a[c.o + i];
        out.push(line.endsWith('\n') ? `-${line}` : `-${line}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = b[c.p + i];
        out.push(line.endsWith('\n') ? `+${line}` : `+${line}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = a[at];
      out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
    }
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
