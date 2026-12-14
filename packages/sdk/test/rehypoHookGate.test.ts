/**
 * The anchored-hook gate ported from gage.cash (rehypoHookGate.ts; shared/rehypo-hook-gate.mjs): a declared-range source
 * passes only on the kit's anchored hook, every immutable written for its pool, over two gage sources with equal float
 * targets. Against a stand-in manifest, so it runs without the kit's build.
 */
import { existsSync } from "node:fs";
import { keccak256, pad, toHex, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { anchoredHookProblems, paritySqrtPrice, readAnchoredHook, type RehypoGateSourceFacts, type ReviewedAnchoredHook } from "../src/rehypoHookGate.js";
import { REVIEWED_ANCHORED_HOOKS } from "../src/rehypoReviewedHooks.js";

const NAMES = ["poolManager", "YIELD_SOURCE_0", "YIELD_SOURCE_1", "ANCHOR_SOURCE_0", "ANCHOR_SOURCE_1", "RANGE_WIDTH", "PRICED_0", "PRICED_1", "PARITY_SQRT_PRICE", "PARITY_TICK"];
/** The failsafe hook's too: the least fee a draw earns in each token, and the lending it gives up (D492). */
const FAILSAFE_NAMES = [...NAMES, "MIN_DRAW_FEE_0", "MIN_DRAW_FEE_1", "FORGONE_PIPS"];
/** A fee hook's too: the bounds every swap's fee is held between, and the module and pool its quote is read from. */
const FEE_NAMES = ["FEE_FLOOR", "FEE_CAP", "FEE_MODULE", "FEE_POOL_ID"];
const PM: Address = "0x00000000000000000000000000000000000000aa";
const HOOK: Address = "0x00000000000000000000000000000000000000bb";
const S0: Address = "0x00000000000000000000000000000000000000c0";
const S1: Address = "0x00000000000000000000000000000000000000c1";
const FOREIGN: Address = "0x00000000000000000000000000000000000000f0";
const ZERO: Address = "0x0000000000000000000000000000000000000000";

const code = new Uint8Array(400).map((_, i) => (i * 13 + 5) % 251);
const immutables: Record<string, number[]> = Object.fromEntries(NAMES.map((n, i) => [n, [8 + 34 * i]]));
const masked = code.slice();
for (const starts of Object.values(immutables)) for (const s of starts) masked.fill(0, s, s + 32);
const hooks: Record<string, ReviewedAnchoredHook> = { AnchoredUnlockCheckedHook: { failsafe: false, codeSize: code.length, maskedCodeHash: keccak256(masked), immutables } };

function deploy(values: Record<string, bigint>): Hex {
  const out = code.slice();
  for (const [name, [s]] of Object.entries(immutables)) {
    const hex = pad(toHex(BigInt.asUintN(256, values[name] ?? 0n)), { size: 32 });
    for (let i = 0; i < 32; i++) out[s! + i] = parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16);
  }
  return toHex(out);
}

const STABLE = { poolManager: BigInt(PM), YIELD_SOURCE_0: BigInt(S0), YIELD_SOURCE_1: BigInt(S1), ANCHOR_SOURCE_0: BigInt(S0), ANCHOR_SOURCE_1: BigInt(S1),
  RANGE_WIDTH: 20n, PRICED_0: 0n, PRICED_1: 0n, PARITY_SQRT_PRICE: paritySqrtPrice(18, 6), PARITY_TICK: 0n };
const FACTS: Record<string, RehypoGateSourceFacts> = {
  [S0]: { depositor: HOOK, rangeTicks: 20, pricedToken: ZERO, failsafeBps: 0, floatBps: 2000, decimals: 18 },
  [S1]: { depositor: HOOK, rangeTicks: 20, pricedToken: ZERO, failsafeBps: 0, floatBps: 2000, decimals: 6 },
};
const gate = (hookCode: Hex, facts = FACTS, gage: readonly Address[] = [S0, S1]) => anchoredHookProblems({
  hook: HOOK, code: hookCode, source: S1, poolManager: PM, hooks,
  isSource: (s) => Promise.resolve(gage.includes(s)), sourceFacts: (s) => Promise.resolve(facts[s]!),
});

describe("the anchored-hook gate", () => {
  it("passes the kit hook a constructor wrote for two gage sources with equal float targets", async () => {
    expect(await gate(deploy(STABLE))).toEqual([]);
    expect(readAnchoredHook(deploy(STABLE), hooks)).toMatchObject({ name: "AnchoredUnlockCheckedHook", failsafe: false });
  });

  it("refuses another code, a foreign second source, a split immutable and unequal float targets, in fixed words", async () => {
    expect(await gate("0x6080604052")).toEqual(["the hook is not one of the lender kit's anchored hooks (its runtime code, immutables masked): a declared range needs one"]);
    expect(await gate(deploy({ ...STABLE, YIELD_SOURCE_1: BigInt(FOREIGN), ANCHOR_SOURCE_1: BigInt(FOREIGN) }))).toEqual([
      `${S1} is not one of the hook's sources`,
      `the hook's source ${FOREIGN} is not a gage source: it could steer the anchor and lock the LPs`,
    ]);
    expect(await gate(deploy({ ...STABLE, PRICED_0: 2n }))).toEqual(["the hook's PRICED_0 holds what no constructor writes"]);
    expect(await gate(deploy(STABLE), { ...FACTS, [S0]: { ...FACTS[S0]!, floatBps: 10_000 } }))
      .toEqual(["the two sides' float targets differ (100% and 20%): a declared range takes equal float targets"]);
    expect(await gate(deploy({ ...STABLE, PARITY_SQRT_PRICE: paritySqrtPrice(6, 18) }))).toEqual(["the hook's parity is not its tokens'"]);
  });

  it("reads the failsafe hook's draw economics: any least fee, forgone lending up to 10,000 pips", () => {
    const words: Record<string, number[]> = Object.fromEntries(FAILSAFE_NAMES.map((n, i) => [n, [8 + 34 * i]]));
    const failsafeCode = new Uint8Array(600).map((_, i) => (i * 17 + 3) % 251);
    const blank = failsafeCode.slice();
    for (const starts of Object.values(words)) for (const s of starts) blank.fill(0, s, s + 32);
    const record: ReviewedAnchoredHook = { failsafe: true, codeSize: failsafeCode.length, maskedCodeHash: keccak256(blank), immutables: words };
    const write = (values: Record<string, bigint>): Hex => {
      const out = failsafeCode.slice();
      for (const [name, [s]] of Object.entries(words)) {
        const hex = pad(toHex(BigInt.asUintN(256, values[name] ?? 0n)), { size: 32 });
        for (let i = 0; i < 32; i++) out[s! + i] = parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16);
      }
      return toHex(out);
    };
    const failsafeHooks = { AnchoredFailsafeUnlockCheckedHook: record };
    const economics = { ...STABLE, MIN_DRAW_FEE_0: 10n ** 17n, MIN_DRAW_FEE_1: 2n ** 256n - 1n, FORGONE_PIPS: 10_000n };
    expect(readAnchoredHook(write(economics), failsafeHooks)).toMatchObject({ name: "AnchoredFailsafeUnlockCheckedHook", failsafe: true });
    expect(readAnchoredHook(write({ ...economics, FORGONE_PIPS: 10_001n }), failsafeHooks))
      .toEqual({ problem: "the hook's FORGONE_PIPS holds what no constructor writes" });
  });

  it("reads a fee hook's bounds: a floor from 100 pips, a cap from the floor to 50,000, any module and pool", () => {
    const names = [...NAMES, ...FEE_NAMES];
    const words: Record<string, number[]> = Object.fromEntries(names.map((n, i) => [n, [8 + 34 * i]]));
    const feeCode = new Uint8Array(600).map((_, i) => (i * 19 + 7) % 251);
    const blank = feeCode.slice();
    for (const starts of Object.values(words)) for (const s of starts) blank.fill(0, s, s + 32);
    const record: ReviewedAnchoredHook = { failsafe: false, codeSize: feeCode.length, maskedCodeHash: keccak256(blank), immutables: words };
    const write = (values: Record<string, bigint>): Hex => {
      const out = feeCode.slice();
      for (const [name, [s]] of Object.entries(words)) {
        const hex = pad(toHex(BigInt.asUintN(256, values[name] ?? 0n)), { size: 32 });
        for (let i = 0; i < 32; i++) out[s! + i] = parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16);
      }
      return toHex(out);
    };
    const feeHooks = { AnchoredFeeHook: record };
    const fees = { ...STABLE, FEE_FLOOR: 100n, FEE_CAP: 50_000n, FEE_MODULE: BigInt(FOREIGN), FEE_POOL_ID: 2n ** 256n - 1n };
    expect(readAnchoredHook(write(fees), feeHooks)).toMatchObject({ name: "AnchoredFeeHook", failsafe: false });
    expect(readAnchoredHook(write({ ...fees, FEE_FLOOR: 99n }), feeHooks))
      .toEqual({ problem: "the hook's fee bounds (99 to 50000 pips) are not ones its constructor takes" });
    expect(readAnchoredHook(write({ ...fees, FEE_FLOOR: 300n, FEE_CAP: 299n }), feeHooks))
      .toEqual({ problem: "the hook's fee bounds (300 to 299 pips) are not ones its constructor takes" });
    expect(readAnchoredHook(write({ ...fees, FEE_CAP: 50_001n }), feeHooks))
      .toEqual({ problem: "the hook's fee bounds (100 to 50001 pips) are not ones its constructor takes" });
    expect(readAnchoredHook(write({ ...fees, FEE_MODULE: 1n << 160n }), feeHooks))
      .toEqual({ problem: "the hook's FEE_MODULE holds what no constructor writes" });
  });

  it("holds the kit's manifest: its four hooks, every immutable it reads, within EIP-170", () => {
    expect(Object.keys(REVIEWED_ANCHORED_HOOKS)).toEqual(["AnchoredUnlockCheckedHook", "AnchoredFailsafeUnlockCheckedHook", "AnchoredFeeHook", "AnchoredFailsafeFeeHook"]);
    for (const [name, h] of Object.entries(REVIEWED_ANCHORED_HOOKS)) {
      expect(Object.keys(h.immutables)).toEqual([...(h.failsafe ? FAILSAFE_NAMES : NAMES), ...(name.endsWith("FeeHook") ? FEE_NAMES : [])]);
      expect(h.codeSize).toBeLessThanOrEqual(24_576);
    }
  });
});

const SHARED = new URL("../../../shared/rehypo-reviewed-hooks.mjs", import.meta.url);
describe.skipIf(!existsSync(SHARED))("the SDK's manifest", () => {
  it("is gage.cash's own (scripts/rehypo-hook-manifest.mjs writes both)", async () => {
    const shared = await import(SHARED.href) as { REVIEWED_ANCHORED_HOOKS: unknown };
    expect(JSON.parse(JSON.stringify(REVIEWED_ANCHORED_HOOKS))).toEqual(JSON.parse(JSON.stringify(shared.REVIEWED_ANCHORED_HOOKS)));
  });
});
