/**
 * The anchored-hook gate on a declared-range rehypo source (docs/rehypo-source.md, item 6), gage.cash's own
 * (shared/rehypo-hook-gate.mjs) ported here, with the same sentences: an exit is prepared on a source declared narrower
 * than the full range only when its hook is the lender kit's anchored hook (its runtime code, immutables masked, against
 * `REVIEWED_ANCHORED_HOOKS`), every immutable written as the kit's constructor writes it for this pool, over two sources
 * a gage factory created and bound to it, with equal float targets. Otherwise a second source gage did not create could
 * steer the range, or refuse the removal the exit is for.
 */
import { keccak256, toHex, type Address, type Hex } from "viem";
import { REVIEWED_ANCHORED_HOOKS } from "./rehypoReviewedHooks.js";

/** One of the kit's anchored hooks as scripts/rehypo-hook-manifest.mjs records it. */
export interface ReviewedAnchoredHook {
  readonly failsafe: boolean;
  readonly codeSize: number;
  readonly maskedCodeHash: string;
  readonly immutables: Readonly<Record<string, readonly number[]>>;
}

/** What the gate reads of each of the hook's sources: its asset's decimals among them. */
export interface RehypoGateSourceFacts {
  depositor: Address; rangeTicks: number; pricedToken: Address; failsafeBps: number; floatBps: number; decimals: number;
}

export type ReadAnchoredHook = { name: string; failsafe: boolean; values: Record<string, bigint>; problem?: undefined } | { problem: string };

const Q192 = 1n << 192n;
const WORD = 2n ** 256n;
/**
 * What a constructor can write in each immutable's word; the failsafe hook's forgone lending is at most 10,000 pips, and
 * a fee hook's module's pool id is any 32 bytes.
 */
const KINDS: Readonly<Record<string, "address" | "uint24" | "bool" | "uint160" | "int24" | "uint256" | "pips" | "bytes32">> = {
  poolManager: "address", YIELD_SOURCE_0: "address", YIELD_SOURCE_1: "address", ANCHOR_SOURCE_0: "address", ANCHOR_SOURCE_1: "address",
  RANGE_WIDTH: "uint24", PRICED_0: "bool", PRICED_1: "bool", PARITY_SQRT_PRICE: "uint160", PARITY_TICK: "int24",
  MIN_DRAW_FEE_0: "uint256", MIN_DRAW_FEE_1: "uint256", FORGONE_PIPS: "pips",
  FEE_FLOOR: "uint24", FEE_CAP: "uint24", FEE_MODULE: "address", FEE_POOL_ID: "bytes32",
};
/** A fee hook's bounds as its constructor holds them (the kit's `BoundedFee`): a floor from 100 pips, a cap up to 50,000. */
const MIN_FEE_FLOOR = 100n;
const MAX_FEE_CAP = 50_000n;

function clean(name: string, word: bigint): boolean {
  switch (KINDS[name]) {
    case "address": case "uint160": return word < 1n << 160n;
    case "uint24": return word < 1n << 24n;
    case "bool": return word === 0n || word === 1n;
    case "int24": return word < 1n << 23n || word >= WORD - (1n << 23n);
    case "uint256": case "bytes32": return true;
    case "pips": return word <= 10_000n;
    default: return false;
  }
}

/** What refuses a fee hook's bounds, or null: the floor from `MIN_FEE_FLOOR`, the cap from the floor to `MAX_FEE_CAP`. */
function feeBoundsProblem(values: Record<string, bigint>): string | null {
  const { FEE_FLOOR: floor, FEE_CAP: cap } = values;
  if (floor === undefined && cap === undefined) return null;
  if (floor === undefined || cap === undefined || floor < MIN_FEE_FLOOR || cap < floor || cap > MAX_FEE_CAP) {
    return `the hook's fee bounds (${floor} to ${cap} pips) are not ones its constructor takes`;
  }
  return null;
}

function bytesOf(hex: Hex): Uint8Array {
  const h = hex.slice(2);
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** The address an immutable's word holds, lowercase. */
export const addressOf = (word: bigint): Address => `0x${word.toString(16).padStart(40, "0")}`;

/**
 * Which of the kit's anchored hooks `code` is, immutables masked, and each immutable's value; `{ problem }` when it is
 * none of them, an immutable's occurrences differ, or a word holds what no constructor writes.
 */
export function readAnchoredHook(code: Hex, hooks: Readonly<Record<string, ReviewedAnchoredHook>> = REVIEWED_ANCHORED_HOOKS): ReadAnchoredHook {
  const bytes = bytesOf(code);
  for (const [name, h] of Object.entries(hooks)) {
    if (bytes.length !== h.codeSize) continue;
    const masked = bytes.slice();
    for (const starts of Object.values(h.immutables)) for (const s of starts) masked.fill(0, s, s + 32);
    if (keccak256(masked).toLowerCase() !== h.maskedCodeHash.toLowerCase()) continue;
    const values: Record<string, bigint> = {};
    for (const [immutable, starts] of Object.entries(h.immutables)) {
      const words = starts.map((s) => toHex(bytes.subarray(s, s + 32)));
      if (new Set(words).size !== 1) return { problem: `the hook's ${immutable} differs between its occurrences: no constructor wrote this code` };
      const word = BigInt(words[0]!);
      if (!clean(immutable, word)) return { problem: `the hook's ${immutable} holds what no constructor writes` };
      values[immutable] = word;
    }
    const bounds = feeBoundsProblem(values);
    if (bounds) return { problem: bounds };
    return { name, failsafe: h.failsafe, values };
  }
  return { problem: "the hook is not one of the lender kit's anchored hooks (its runtime code, immutables masked): a declared range needs one" };
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) >> 1n;
  while (y < x) { x = y; y = (y + n / y) >> 1n; }
  return x;
}

/** A stable pair's anchor as the kit's constructor computes it: one whole token0 for one whole token1, a v4 sqrt price. */
export function paritySqrtPrice(decimals0: number, decimals1: number): bigint {
  const d0 = BigInt(decimals0), d1 = BigInt(decimals1);
  return d1 >= d0 ? isqrt(10n ** (d1 - d0) * Q192) : isqrt(Q192 / 10n ** (d0 - d1));
}

const zero = (a: string) => /^0x0{40}$/i.test(a);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Everything that refuses a declared-range `source` on its `hook`, as sentences; empty when the gate holds. `code` is
 * the hook's runtime code, `poolManager` the chain's; `isSource` answers whether a gage factory created a source, and
 * `sourceFacts` reads one.
 */
export async function anchoredHookProblems(input: {
  hook: Address; code: Hex; source: Address; poolManager: Address;
  isSource: (source: Address) => Promise<boolean>; sourceFacts: (source: Address) => Promise<RehypoGateSourceFacts>;
  hooks?: Readonly<Record<string, ReviewedAnchoredHook>>;
}): Promise<string[]> {
  const read = readAnchoredHook(input.code, input.hooks);
  if (read.problem !== undefined) return [read.problem];
  const v = read.values;
  const s0 = addressOf(v.YIELD_SOURCE_0!), s1 = addressOf(v.YIELD_SOURCE_1!);
  const problems: string[] = [];
  if (!same(addressOf(v.poolManager!), input.poolManager)) problems.push(`the hook's PoolManager ${addressOf(v.poolManager!)} is not the chain's`);
  if (!same(addressOf(v.ANCHOR_SOURCE_0!), s0) || !same(addressOf(v.ANCHOR_SOURCE_1!), s1)) problems.push("the hook anchors its range on other sources than it holds");
  if (!same(input.source, s0) && !same(input.source, s1)) problems.push(`${input.source} is not one of the hook's sources`);
  for (const s of [s0, s1]) {
    if (!(await input.isSource(s))) problems.push(`the hook's source ${s} is not a gage source: it could steer the anchor and lock the LPs`);
  }
  if (problems.length) return problems;
  const [f0, f1] = await Promise.all([input.sourceFacts(s0), input.sourceFacts(s1)]);
  if (!same(f0.depositor, input.hook) || !same(f1.depositor, input.hook)) problems.push("both of the hook's sources must be bound to it");
  if (f0.rangeTicks === 0 || f1.rangeTicks === 0) problems.push("both of the hook's sources must declare a range");
  else if (Number(v.RANGE_WIDTH) !== Math.max(f0.rangeTicks, f1.rangeTicks)) problems.push(`the hook's range is ${v.RANGE_WIDTH} ticks, not its sources' ${Math.max(f0.rangeTicks, f1.rangeTicks)}`);
  if ((v.PRICED_0 === 1n) === zero(f0.pricedToken) || (v.PRICED_1 === 1n) === zero(f1.pricedToken)) problems.push("the hook's priced sides are not its sources'");
  const failsafe = f0.failsafeBps !== 0 || f1.failsafeBps !== 0;
  if (read.failsafe !== failsafe) problems.push(failsafe ? "a source has the vault failsafe and the hook does not ask for it" : "the hook asks a failsafe neither source has");
  if (f0.floatBps !== f1.floatBps) problems.push(`the two sides' float targets differ (${f0.floatBps / 100}% and ${f1.floatBps / 100}%): a declared range takes equal float targets`);
  const parity = zero(f0.pricedToken) && zero(f1.pricedToken) ? paritySqrtPrice(f0.decimals, f1.decimals) : 0n;
  if (v.PARITY_SQRT_PRICE !== parity) problems.push("the hook's parity is not its tokens'");
  return problems;
}
