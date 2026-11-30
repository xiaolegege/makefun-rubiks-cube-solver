// main.ts — a Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver,
// 29 November 2026" bounty (rubiks-cube-solver-01-run-20261129).
//
// Written by an AI agent for that bounty. It implements Herbert Kociemba's two-phase
// algorithm from the algorithm's published description: phase 1 brings the cube into the
// subgroup <U, D, R2, F2, L2, B2>, phase 2 solves inside it. Both phases are IDA* searches
// over coordinates with pruning tables the program builds itself at start-up, and the
// search keeps the shortest solution it finds inside a fixed node budget.
//
// The program runs as `node /bot/main.ts` on Node 22 (plain JavaScript here, no
// TypeScript-only syntax, Node built-ins only, nothing installed). It reads the set's
// cubes from MAKEFUN_INPUT_DIR (default /input): /input/<id>/cube.txt, one 54-letter
// facelet string per instance, and writes /output/<id>/solution.txt (MAKEFUN_OUTPUT_DIR,
// default /output), one move string per instance, moves separated by white space.
//
// Determinism: every search is bounded by a count of search nodes, never by the clock,
// and nothing reads the environment, the clock or any file outside /input and /output,
// so two runs on the same set write identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
//
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7); edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR (0..11). A cube is four arrays: cp, co (corners),
// ep, eo (edges). The six quarter-turns below are the published cubie tables for
// those moves (Kociemba's CubieCube): for a move, the cubie now at a position is the
// one the table names, with the orientation delta the table names.

const FACES = 'URFDLB';

// cp / co for the quarter-turns U, R, F, D, L, B.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
// ep / eo for the quarter-turns U, R, F, D, L, B.
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

/** A fresh solved cube. */
function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** A copy of a cube. */
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

/** Applies one quarter-turn of a face (face 0..5) to a cube, in place. */
function turnFace(c, face) {
  const cp = c.cp;
  const co = c.co;
  const ep = c.ep;
  const eo = c.eo;
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  const p = CP[face];
  const q = CO[face];
  const r = EP[face];
  const s = EO[face];
  for (let i = 0; i < 8; i++) {
    ncp[i] = cp[p[i]];
    nco[i] = (co[p[i]] + q[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = ep[r[i]];
    neo[i] = (eo[r[i]] + s[i]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

/**
 * Applies one move to a cube, in place. A move is numbered face * 3 + power:
 * power 0 a quarter turn, 1 a half turn, 2 a counter-quarter turn.
 */
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, face);
}

/** Whether a cube is solved. */
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------- facelets
//
// The facelet string is Kociemba's: 54 letters, faces in the order U, R, F, D,
// L, B, nine facelets each, read row by row as the face is seen from outside the
// cube with U up for R, F, L and B. Each letter names the face whose centre colour
// the facelet has, so the solved cube is UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDD
// LLLLLLLLLBBBBBBBBB.

const faceletIndex = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [faceletIndex('U', 9), faceletIndex('R', 1), faceletIndex('F', 3)],
  [faceletIndex('U', 7), faceletIndex('F', 1), faceletIndex('L', 3)],
  [faceletIndex('U', 1), faceletIndex('L', 1), faceletIndex('B', 3)],
  [faceletIndex('U', 3), faceletIndex('B', 1), faceletIndex('R', 3)],
  [faceletIndex('D', 3), faceletIndex('F', 9), faceletIndex('R', 7)],
  [faceletIndex('D', 1), faceletIndex('L', 9), faceletIndex('F', 7)],
  [faceletIndex('D', 7), faceletIndex('B', 9), faceletIndex('L', 7)],
  [faceletIndex('D', 9), faceletIndex('R', 9), faceletIndex('B', 7)],
];
const EDGE_FACELET = [
  [faceletIndex('U', 6), faceletIndex('R', 2)],
  [faceletIndex('U', 8), faceletIndex('F', 2)],
  [faceletIndex('U', 4), faceletIndex('L', 2)],
  [faceletIndex('U', 2), faceletIndex('B', 2)],
  [faceletIndex('D', 6), faceletIndex('R', 8)],
  [faceletIndex('D', 2), faceletIndex('F', 8)],
  [faceletIndex('D', 4), faceletIndex('L', 8)],
  [faceletIndex('D', 8), faceletIndex('B', 8)],
  [faceletIndex('F', 6), faceletIndex('R', 4)],
  [faceletIndex('F', 4), faceletIndex('L', 6)],
  [faceletIndex('B', 6), faceletIndex('L', 4)],
  [faceletIndex('B', 4), faceletIndex('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a facelet string names, or null when it names no cube a cube can be in. */
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

/** The facelet string of a cube. */
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

/** The name of a move number: U, U2, U', R, ... */
function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ---------------------------------------------------------------- coordinates
//
// Phase 1 reads the cube through three coordinates:
//   twist — the corners' orientation, 0..2186 (base 3 over the first seven corners)
//   flip  — the edges' orientation, 0..2047 (base 2 over the first eleven edges)
//   slice — which four of the twelve edge slots hold the UD-slice edges (FR, FL, BL,
//           BR), 0..494, as a combination index
// Phase 2, inside the subgroup, reads it through three more:
//   cp        — the corners' permutation, 0..40319 (factorial number system)
//   epUD      — the permutation of the eight non-slice edges, 0..40319
//   slicePerm — the order of the four slice edges in their slots, 0..23
// A coordinate is read off a cube and set on one, so every move table below is built
// by putting a coordinate's value on a cube, turning it, and reading the value back.

function cnk(n, k) {
  if (n < k || k < 0) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

/** Corner orientation index of a cube. */
function getTwist(c) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + c.co[i];
  return v;
}
/** Edge orientation index of a cube. */
function getFlip(c) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + c.eo[i];
  return v;
}
/** Slice combination index of a cube: the slots holding the slice edges (8..11). */
function getSlice(c) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) slots.push(i);
  return cnk(slots[0], 1) + cnk(slots[1], 2) + cnk(slots[2], 3) + cnk(slots[3], 4);
}
/** Corner permutation index of a cube (Lehmer code). */
function getCp(c) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.cp[j] < c.cp[i]) smaller++;
    v += smaller * FACT[7 - i];
  }
  return v;
}
/** Permutation index of the eight non-slice edges, read in slot order. */
function getEpUD(c) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] < 8) seq.push(c.ep[i]);
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (seq[j] < seq[i]) smaller++;
    v += smaller * FACT[7 - i];
  }
  return v;
}
/** Order index of the four slice edges, read in slot order. */
function getSlicePerm(c) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) seq.push(c.ep[i] - 8);
  let v = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (seq[j] < seq[i]) smaller++;
    v += smaller * FACT[3 - i];
  }
  return v;
}

/** Puts a twist index on a solved cube (other coordinates stay solved). */
function setTwist(c, idx) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    c.co[i] = idx % 3;
    sum += c.co[i];
    idx = (idx / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}
/** Puts a flip index on a solved cube. */
function setFlip(c, idx) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    c.eo[i] = idx % 2;
    sum += c.eo[i];
    idx = (idx / 2) | 0;
  }
  c.eo[11] = sum % 2;
}
/** Puts a slice combination index on a solved cube. */
function setSlice(c, idx) {
  let s3 = 11;
  while (cnk(s3, 4) > idx) s3--;
  let rest = idx - cnk(s3, 4);
  let s2 = s3 - 1;
  while (cnk(s2, 3) > rest) s2--;
  rest -= cnk(s2, 3);
  let s1 = s2 - 1;
  while (cnk(s1, 2) > rest) s1--;
  rest -= cnk(s1, 2);
  const s0 = rest;
  const slots = [s0, s1, s2, s3];
  const sliceEdges = [8, 9, 10, 11];
  const otherEdges = [0, 1, 2, 3, 4, 5, 6, 7];
  let a = 0;
  let b = 0;
  for (let i = 0; i < 12; i++) {
    if (a < 4 && slots[a] === i) {
      c.ep[i] = sliceEdges[a++];
    } else {
      c.ep[i] = otherEdges[b++];
    }
  }
}
/** Puts a corner permutation index on a solved cube. */
function setCp(c, idx) {
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const d = (idx / f) | 0;
    idx %= f;
    c.cp[i] = rest.splice(d, 1)[0];
  }
}
/** Puts a UD-edge permutation index on a solved cube (slice edges stay home). */
function setEpUD(c, idx) {
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const d = (idx / f) | 0;
    idx %= f;
    c.ep[i] = rest.splice(d, 1)[0];
  }
  for (let i = 8; i < 12; i++) c.ep[i] = i;
}
/** Puts a slice-edge order index on a solved cube (UD edges stay home). */
function setSlicePerm(c, idx) {
  const rest = [8, 9, 10, 11];
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const d = (idx / f) | 0;
    idx %= f;
    c.ep[8 + i] = rest.splice(d, 1)[0];
  }
}

// ---------------------------------------------------------------- tables
//
// Move tables: the coordinate a move takes a coordinate to. Pruning tables: the
// fewest moves that take a coordinate pair back to solved, found by breadth-first
// search from solved. All are built once at start-up, deterministically.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_SP = 24;
/** The slice index of the solved cube in the combination numbering above. */
const SLICE_SOLVED = 494;

/** Phase 2's moves: U, U2, U', D, D2, D', R2, F2, L2, B2 (move numbers). */
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
/** Index of a move number inside MOVES2, or -1 when it is no phase-2 move. */
const IDX2 = new Int8Array(18).fill(-1);
for (let i = 0; i < MOVES2.length; i++) IDX2[MOVES2[i]] = i;

const T = {};

/** Builds a move table: coordinate `size`, the setter/getter pair, the moves. */
function buildMoveTable(size, set, get, moves) {
  const table = new Int32Array(size * moves.length);
  for (let i = 0; i < size; i++) {
    const fresh = solvedCube();
    set(fresh, i);
    for (let k = 0; k < moves.length; k++) {
      const cube = cloneCube(fresh);
      applyMove(cube, moves[k]);
      table[i * moves.length + k] = get(cube);
    }
  }
  return table;
}

/** Breadth-first search over a coordinate pair; returns depths from solved. */
function buildPruningTable(size, moves, next, solved) {
  const table = new Int8Array(size).fill(-1);
  table[solved] = 0;
  const queue = new Int32Array(size);
  queue[0] = solved;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const depth = table[cur];
    for (let k = 0; k < moves.length; k++) {
      const nxt = next(cur, moves[k]);
      if (table[nxt] === -1) {
        table[nxt] = depth + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return table;
}

/** Builds every move and pruning table once. */
function initTables() {
  if (T.ready) return;
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  T.twistMove = buildMoveTable(N_TWIST, setTwist, getTwist, all18);
  T.flipMove = buildMoveTable(N_FLIP, setFlip, getFlip, all18);
  T.sliceMove = buildMoveTable(N_SLICE, setSlice, getSlice, all18);
  T.cpMove = buildMoveTable(N_CP, setCp, getCp, MOVES2);
  T.epMove = buildMoveTable(N_CP, setEpUD, getEpUD, MOVES2);
  T.spMove = buildMoveTable(N_SP, setSlicePerm, getSlicePerm, MOVES2);
  T.twistSlice = buildPruningTable(
    N_TWIST * N_SLICE,
    all18,
    (i, m) => T.twistMove[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + T.sliceMove[(i % N_SLICE) * 18 + m],
    SLICE_SOLVED,
  );
  T.flipSlice = buildPruningTable(
    N_FLIP * N_SLICE,
    all18,
    (i, m) => T.flipMove[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + T.sliceMove[(i % N_SLICE) * 18 + m],
    SLICE_SOLVED,
  );
  T.cpSlice = buildPruningTable(
    N_CP * N_SP,
    MOVES2,
    (i, m) => T.cpMove[((i / N_SP) | 0) * 10 + IDX2[m]] * N_SP + T.spMove[(i % N_SP) * 10 + IDX2[m]],
    0,
  );
  T.epSlice = buildPruningTable(
    N_CP * N_SP,
    MOVES2,
    (i, m) => T.epMove[((i / N_SP) | 0) * 10 + IDX2[m]] * N_SP + T.spMove[(i % N_SP) * 10 + IDX2[m]],
    0,
  );
  T.ready = true;
}

// ---------------------------------------------------------------- the search
//
// Two-phase IDA*: phase 1 walks the cube into the subgroup <U, D, R2, F2, L2, B2>
// (twist, flip and slice all solved) by iterative deepening; at every phase-1
// solution, phase 2 solves inside the subgroup. The search keeps the shortest
// solution it finds inside a fixed node budget and never looks at the clock, so a
// run is deterministic: the same cube and the same budget give the same answer.
//
// Move order: a face is never turned twice running, and of an opposite pair only
// the first-named face may follow the second (U after D, R after L, F after B are
// left out), so no sequence is walked twice. A phase-1 solution whose last move is
// itself a phase-2 move is left out for the same reason: its phase-2 half would
// start with that move's face turned again.

/** Moves allowed after a move of face `last` (0..5, or 6 for none). */
function nextMoves(last, moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
  }
  return out;
}
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(last, ALL18));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(last, MOVES2));

/** Search nodes a cube may cost, before the search stops and keeps its best. */
const NODES_PER_CUBE = 30000000;

const path = new Int8Array(64);
let searchCube = null;
let best = null;
let bestLen = 23;
let spent = 0;
let budget = 0;
let stopSearch = false;
let stopAtFirst = false;

/** Phase-1 distance: the most moves still needed to reach the subgroup. */
function dist1(twist, flip, slice) {
  const a = T.twistSlice[twist * N_SLICE + slice];
  const b = T.flipSlice[flip * N_SLICE + slice];
  return a > b ? a : b;
}
/** Phase-2 distance: the most moves still needed to solve inside the subgroup. */
function dist2(cp, ep, sp) {
  const a = T.cpSlice[cp * N_SP + sp];
  const b = T.epSlice[ep * N_SP + sp];
  return a > b ? a : b;
}

function phase2(depth, togo, cp, ep, sp, lastFace) {
  if (++spent > budget) {
    stopSearch = true;
    return false;
  }
  if (togo === 0) return dist2(cp, ep, sp) === 0;
  if (dist2(cp, ep, sp) > togo) return false;
  const moves = NEXT2[lastFace];
  for (let k = 0; k < moves.length; k++) {
    const m = moves[k];
    const j = IDX2[m];
    path[depth] = m;
    if (
      phase2(depth + 1, togo - 1, T.cpMove[cp * 10 + j], T.epMove[ep * 10 + j], T.spMove[sp * 10 + j], (m / 3) | 0)
    ) {
      return true;
    }
    if (stopSearch) return false;
  }
  return false;
}

/** Runs phase 2 from the end of a phase-1 path of length d1. */
function startPhase2(d1) {
  const c = cloneCube(searchCube);
  for (let i = 0; i < d1; i++) applyMove(c, path[i]);
  const cp = getCp(c);
  const ep = getEpUD(c);
  const sp = getSlicePerm(c);
  const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
  for (let d2 = dist2(cp, ep, sp); d1 + d2 < bestLen; d2++) {
    if (phase2(d1, d2, cp, ep, sp, lastFace)) {
      best = Array.from(path.subarray(0, d1 + d2));
      bestLen = d1 + d2;
      if (stopAtFirst) stopSearch = true;
      return;
    }
    if (stopSearch) return;
  }
}

function phase1(depth, togo, twist, flip, slice, lastFace) {
  if (++spent > budget) {
    stopSearch = true;
    return;
  }
  if (togo === 0) {
    if (dist1(twist, flip, slice) === 0 && (depth === 0 || IDX2[path[depth - 1]] === -1)) {
      startPhase2(depth);
    }
    return;
  }
  if (dist1(twist, flip, slice) > togo) return;
  const moves = NEXT1[lastFace];
  for (let k = 0; k < moves.length; k++) {
    const m = moves[k];
    path[depth] = m;
    phase1(
      depth + 1,
      togo - 1,
      T.twistMove[twist * 18 + m],
      T.flipMove[flip * 18 + m],
      T.sliceMove[slice * 18 + m],
      (m / 3) | 0,
    );
    if (stopSearch) return;
  }
}

/**
 * The shortest solution of a cube the search finds within `nodeBudget` moves of
 * search (or the first one, with `first`), as move numbers, or null when none fits
 * 22 moves. With `first` it stops at its first solution; otherwise it goes on for
 * shorter ones until the budget is spent.
 */
function solveCube(cube, nodeBudget, first) {
  initTables();
  searchCube = cube;
  best = null;
  bestLen = 23;
  spent = 0;
  budget = nodeBudget;
  stopSearch = false;
  stopAtFirst = first;
  const twist0 = getTwist(cube);
  const flip0 = getFlip(cube);
  const slice0 = getSlice(cube);
  for (let d1 = 0; d1 < bestLen && !stopSearch; d1++) {
    phase1(0, d1, twist0, flip0, slice0, 6);
  }
  return best;
}

// ---------------------------------------------------------------- the run

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let moves = solveCube(cube, NODES_PER_CUBE, false);
  if (moves === null) {
    // Should not happen: a first solution needs far fewer nodes than the budget.
    // Fall back to an unbounded first-solution search so the instance is answered.
    moves = solveCube(cube, Infinity, true);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}


