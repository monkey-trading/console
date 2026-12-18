import { decodeFunctionData, encodeAbiParameters, getAddress, parseAbi, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { ProviderStaking } from "./provider-staking";
import type { Eip1193Provider, WalletChain } from "./provider-wallet";

const ME = "0x00000000000000000000000000000000000000aa";
const TOKEN = "0x00000000000000000000000000000000000000bb";
const STAKING = "0x00000000000000000000000000000000000000cc";
const VAULT = "0x00000000000000000000000000000000000000dd";
const MINTER = "0x00000000000000000000000000000000000000ff";
const OTHER = "0x00000000000000000000000000000000000000AB";
const CANDIDATE = "0x00000000000000000000000000000000000000ee";
const CHAIN: WalletChain = { chainId: 31337, vault: VAULT, usdc: null, add: null, staking: STAKING, minter: MINTER };
const ABI = parseAbi([
  "struct Delegation { address candidate; uint256 amount; }",
  "function stakes(address) view returns (uint256)",
  "function delegationsOf(address) view returns (Delegation[])",
  "function delegatedStake(address) view returns (uint256)",
  "function unstakes(address) view returns (uint256 amount, uint256 claimableAt)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function distributionsClaimed(address) view returns (uint256)",
  "function latestSeq() view returns (uint64)",
  "function monkey() view returns (address)",
  "function approve(address, uint256) returns (bool)",
  "function stake(uint256)",
  "function startUnstake(uint256)",
  "function completeUnstake()",
  "function delegate(address, uint256)",
  "function undelegate(address, uint256)",
  "function redelegate(address, address, uint256)",
  "function claimDistribution(address, uint256, uint64, bytes32[]) returns (uint256)",
]);

interface World { balance: bigint; allowance: bigint; staked: bigint; pending: [bigint, bigint]; paid: bigint; seq: bigint; chainId: number; delegated?: bigint; delegations?: { candidate: Hex; amount: bigint }[] }

/**
 * A provider that answers the contracts' reads from `world` and records the order of every call;
 * `tap` sees each call first, so a test can change the world between reads. It answers no
 * `eth_blockNumber`, which some wallets refuse.
 */
function rig(world: World, chain: WalletChain = CHAIN, token: string = TOKEN, tap: (call: string, world: World) => void = () => undefined) {
  const order: string[] = [];
  const sent: { to: string; name: string; args: readonly unknown[] }[] = [];
  const provider: Eip1193Provider = {
    async request({ method, params = [] }) {
      const list = Array.isArray(params) ? params : [];
      tap(method, world);
      if (method === "eth_chainId") return `0x${world.chainId.toString(16)}`;
      if (method !== "eth_call") throw new Error(`unexpected ${method}`);
      const call = list[0] as { to: string; data: Hex };
      const { functionName } = decodeFunctionData({ abi: ABI, data: call.data });
      tap(functionName, world);
      order.push(`${functionName}@${call.to}${list[1] === "latest" ? "" : `#${String(list[1])}`}`);
      const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value]);
      switch (functionName) {
        case "monkey": return encodeAbiParameters([{ type: "address" }], [token as Hex]);
        case "stakes": return uint(world.staked);
        case "unstakes": return encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], world.pending);
        case "delegatedStake": return uint(world.delegated ?? 0n);
        case "delegationsOf": return encodeAbiParameters([{ type: "tuple[]", components: [{ name: "candidate", type: "address" }, { name: "amount", type: "uint256" }] }], [world.delegations ?? []]);
        case "balanceOf": return uint(world.balance);
        case "allowance": return uint(world.allowance);
        case "distributionsClaimed": return uint(world.paid);
        case "latestSeq": return encodeAbiParameters([{ type: "uint64" }], [world.seq]);
        default: throw new Error(`unexpected call ${functionName}`);
      }
    },
  };
  const send = async (to: string, data: `0x${string}`) => {
    const decoded = decodeFunctionData({ abi: ABI, data });
    sent.push({ to, name: decoded.functionName, args: decoded.args ?? [] });
    return "0xhash";
  };
  const staking = new ProviderStaking(ME, chain, provider, { ensureChain: async () => {}, send, claim: send });
  return { staking, order, sent };
}

const WORLD: World = { balance: 500n, allowance: 0n, staked: 40n, pending: [0n, 0n], paid: 7n, seq: 9n, chainId: 31337 };

describe("ProviderStaking.position", () => {
  it("reads the stake, the unstake, the balance, the vault's payments and checkpoint, one call after another", async () => {
    const { staking, order } = rig({ ...WORLD, pending: [25n, 1_700_000_000n] });
    expect(await staking.position()).toEqual({ stakingEnabled: true, staked: 40n, unstaking: { amount: 25n, claimableAtMs: 1_700_000_000_000 }, balance: 500n, distributionsClaimed: 7n, latestSeq: 9 });
    expect(order).toEqual([`distributionsClaimed@${VAULT}`, `latestSeq@${VAULT}`, `stakes@${STAKING}`, `unstakes@${STAKING}`, `monkey@${MINTER}`, `balanceOf@${TOKEN}`]);
  });

  it("reports no unstake when the contract holds none", async () => {
    expect((await rig(WORLD).staking.position()).unstaking).toBeNull();
  });

  it("refuses to read while the wallet is on another chain", async () => {
    await expect(rig({ ...WORLD, chainId: 1 }).staking.position()).rejects.toThrow("connected to chain 1, not chain 31337");
  });

  it("still reads the vault's payments and checkpoint and the wallet's balance when the build names no staking contract", async () => {
    const { staking, order } = rig(WORLD, { ...CHAIN, staking: null });
    expect(await staking.position()).toEqual({ stakingEnabled: false, staked: 0n, unstaking: null, balance: 500n, distributionsClaimed: 7n, latestSeq: 9 });
    expect(order.some((call) => call.includes(STAKING))).toBe(false);
  });

  it("reads no balance, and does not remember the zero address, while the minter has no token", async () => {
    const { staking, order } = rig(WORLD, CHAIN, "0x0000000000000000000000000000000000000000");
    expect((await staking.position()).balance).toBe(0n);
    await staking.position();
    expect(order.filter((call) => call.startsWith("monkey@"))).toHaveLength(2);
    expect(order.some((call) => call.startsWith("balanceOf"))).toBe(false);
  });

  it("reads no token when the build names no minter", async () => {
    const { staking, order } = rig(WORLD, { ...CHAIN, minter: null });
    expect((await staking.position()).balance).toBe(0n);
    expect(order.some((call) => call.startsWith("monkey@") || call.startsWith("balanceOf"))).toBe(false);
  });
});

describe("ProviderStaking.delegations", () => {
  const delegations = [{ candidate: getAddress(CANDIDATE), amount: 30n }, { candidate: getAddress(OTHER), amount: 10n }];

  it("reads the stake, the delegated stake and each delegation from the staking contract alone, then the two totals again, lowercased", async () => {
    const { staking, order } = rig({ ...WORLD, delegated: 40n, delegations });
    expect(await staking.delegations()).toEqual({ staked: 40n, delegated: 40n, delegations: [{ candidate: CANDIDATE.toLowerCase(), amount: 30n }, { candidate: OTHER.toLowerCase(), amount: 10n }] });
    expect(order).toEqual([`stakes@${STAKING}`, `delegatedStake@${STAKING}`, `delegationsOf@${STAKING}`, `stakes@${STAKING}`, `delegatedStake@${STAKING}`]);
  });

  it("reads nothing when the build names no staking contract", async () => {
    const { staking, order } = rig(WORLD, { ...CHAIN, staking: null });
    expect(await staking.delegations()).toBeNull();
    expect(order).toEqual([]);
  });

  it("reads again when the stake moves between its reads, and says so when it moves on every one", async () => {
    let reads = 0;
    // The first pass sees the stake move after its delegations were read; the second holds still.
    const settles = rig({ ...WORLD, delegated: 40n, delegations }, CHAIN, TOKEN, (call, world) => {
      if (call === "stakes" && ++reads === 2) world.staked = 50n;
    });
    expect((await settles.staking.delegations())?.staked).toBe(50n);
    expect(settles.order.filter((call) => call.startsWith("delegationsOf"))).toHaveLength(2);
    const moving = rig({ ...WORLD, delegated: 40n, delegations }, CHAIN, TOKEN, (call, world) => {
      if (call === "stakes") world.staked += 1n;
    });
    await expect(moving.staking.delegations()).rejects.toThrow("Your stake changed several times");
  });

  it("refuses an answer when the wallet changed chain during the read", async () => {
    const { staking } = rig({ ...WORLD, delegated: 40n, delegations }, CHAIN, TOKEN, (call, world) => {
      if (call === "delegationsOf") world.chainId = 1;
    });
    await expect(staking.delegations()).rejects.toThrow("connected to chain 1, not chain 31337");
  });

  it("refuses delegations that do not add up to the delegated stake, or pass the stake, which only a lying RPC answers, and a wallet on another chain", async () => {
    await expect(rig({ ...WORLD, delegated: 39n, delegations }).staking.delegations()).rejects.toThrow("do not add up");
    await expect(rig({ ...WORLD, staked: 39n, delegated: 40n, delegations }).staking.delegations()).rejects.toThrow("do not add up");
    await expect(rig({ ...WORLD, chainId: 1, delegated: 40n, delegations }).staking.delegations()).rejects.toThrow("connected to chain 1, not chain 31337");
  });
});

describe("ProviderStaking transactions", () => {
  it("delegates, takes back and moves amounts on the staking contract", async () => {
    const { staking, sent } = rig(WORLD);
    await staking.delegate(CANDIDATE, 300n);
    await staking.undelegate(CANDIDATE, 100n);
    await staking.redelegate(CANDIDATE, OTHER, 50n);
    expect(sent).toEqual([
      { to: STAKING, name: "delegate", args: [getAddress(CANDIDATE), 300n] },
      { to: STAKING, name: "undelegate", args: [getAddress(CANDIDATE), 100n] },
      { to: STAKING, name: "redelegate", args: [getAddress(CANDIDATE), getAddress(OTHER), 50n] },
    ]);
  });

  it("refuses a zero amount, a move to the same candidate, and any change when the build names no staking contract, sending nothing", async () => {
    const { staking, sent } = rig(WORLD);
    await expect(staking.delegate(CANDIDATE, 0n)).rejects.toThrow("greater than zero");
    await expect(staking.undelegate(CANDIDATE, 0n)).rejects.toThrow("greater than zero");
    await expect(staking.redelegate(CANDIDATE, CANDIDATE.toUpperCase().replace("0X", "0x"), 5n)).rejects.toThrow("the candidate it is already delegated to");
    expect(sent).toEqual([]);
    await expect(rig(WORLD, { ...CHAIN, staking: null }).staking.delegate(CANDIDATE, 5n)).rejects.toThrow("Staking is not currently available");
  });

  it("approves the staking contract for the amount before staking when the allowance is short", async () => {
    const { staking, sent } = rig(WORLD);
    await staking.stake(100n);
    expect(sent.map((tx) => [tx.name, tx.to])).toEqual([["approve", TOKEN], ["stake", STAKING]]);
    expect(sent[0]?.args).toEqual([STAKING, 100n]);
    expect(sent[1]?.args).toEqual([100n]);
  });

  it("skips the approval when the allowance covers it", async () => {
    const { staking, sent } = rig({ ...WORLD, allowance: 100n });
    await staking.stake(100n);
    expect(sent.map((tx) => tx.name)).toEqual(["stake"]);
  });

  it("refuses to stake, or unstake, when the build names no staking contract", async () => {
    const { staking, sent } = rig(WORLD, { ...CHAIN, staking: null });
    await expect(staking.stake(1n)).rejects.toThrow("Staking is not currently available");
    await expect(staking.startUnstake(1n)).rejects.toThrow("Staking is not currently available");
    expect(sent).toEqual([]);
  });

  it("refuses to stake while the vault has no token", async () => {
    const { staking, sent } = rig(WORLD, CHAIN, "0x0000000000000000000000000000000000000000");
    await expect(staking.stake(1n)).rejects.toThrow("The MONKEY token is not yet available");
    expect(sent).toEqual([]);
  });

  it("refuses to stake more than the wallet holds, and nothing", async () => {
    const { staking, sent } = rig(WORLD);
    await expect(staking.stake(501n)).rejects.toThrow("less MONKEY");
    await expect(staking.stake(0n)).rejects.toThrow("greater than zero");
    expect(sent).toEqual([]);
  });

  it("sends the unstake calls to the staking contract", async () => {
    const { staking, sent } = rig(WORLD);
    await staking.startUnstake(5n);
    await staking.completeUnstake();
    expect(sent.map((tx) => [tx.name, tx.to])).toEqual([["startUnstake", STAKING], ["completeUnstake", STAKING]]);
  });

  it("claims a distribution on the vault with the proof's amount and siblings, and only for its own account", async () => {
    const { staking, sent } = rig(WORLD);
    const sibling = `0x${"11".repeat(32)}`;
    await staking.claimDistribution({ seq: 9, root: `0x${"22".repeat(32)}`, account: ME, entitled: "123", siblings: [sibling] });
    expect(sent[0]?.to).toBe(VAULT);
    expect(sent[0]?.name).toBe("claimDistribution");
    // viem decodes addresses checksummed.
    expect(String(sent[0]?.args[0]).toLowerCase()).toBe(ME);
    expect(sent[0]?.args.slice(1)).toEqual([123n, 9n, [sibling]]);
    await expect(staking.claimDistribution({ seq: 9, root: "0x", account: "0x00000000000000000000000000000000000000ee", entitled: "1", siblings: [] })).rejects.toThrow("another account");
    await expect(staking.claimDistribution({ seq: 9, root: "0x", account: ME, entitled: "0", siblings: [] })).rejects.toThrow("no distribution to claim");
  });
});
