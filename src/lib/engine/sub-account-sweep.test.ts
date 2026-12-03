import { decodeFunctionData, encodeAbiParameters, parseAbi } from "viem";
import { describe, expect, it } from "vitest";

import { ProviderSweep } from "./sub-account-sweep";
import type { Eip1193Provider, WalletChain } from "./provider-wallet";

const OWNER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const SUB = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const USDC = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const FACTORY = "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const chain = (factory: string | null): WalletChain => ({ chainId: 31337, vault: "0x1", usdc: USDC, add: null, subAccountFactory: factory });

function provider(code: string, balance: bigint): Eip1193Provider {
  return { request: async ({ method, params }) => (method === "eth_call" ? ((params as readonly { to: string }[])[0]?.to) === USDC ? encodeAbiParameters([{ type: "uint256" }], [balance]) : code : null) };
}

describe("a sub-account's sweep", () => {
  it("reads the USDC at the address and whether a contract stands there", async () => {
    expect(await new ProviderSweep(OWNER, chain(null), provider("0x000000000000000000000000000000000000000000000000000000000000dead", 5n), async () => "0x").standing(SUB)).toEqual({ balance: 5n, deployed: true });
    expect(await new ProviderSweep(OWNER, chain(null), provider("0x", 0n), async () => "0x").standing(SUB)).toEqual({ balance: 0n, deployed: false });
  });

  it("sweeps USDC at a deployed contract with one transaction to it", async () => {
    const sent: { to: string; data: `0x${string}` }[] = [];
    await new ProviderSweep(OWNER, chain(null), provider("0x000000000000000000000000000000000000000000000000000000000000dead", 5n), async (to, data) => { sent.push({ to, data }); return "0x"; }).sweep(SUB, 0, () => undefined);
    expect(sent.map((tx) => tx.to)).toEqual([SUB]);
    const call = decodeFunctionData({ abi: parseAbi(["function sweep(address token)"]), data: sent[0]?.data ?? "0x" });
    expect(call.args?.map((arg) => String(arg).toLowerCase())).toEqual([USDC]);
  });

  it("creates the contract first, for this owner and index, when none stands there", async () => {
    const sent: { to: string; data: `0x${string}` }[] = [];
    await new ProviderSweep(OWNER, chain(FACTORY), provider("0x", 5n), async (to, data) => { sent.push({ to, data }); return "0x"; }).sweep(SUB, 3, () => undefined);
    expect(sent.map((tx) => tx.to)).toEqual([FACTORY, SUB]);
    const deploy = decodeFunctionData({ abi: parseAbi(["function deploy(address owner, uint256 index)"]), data: sent[0]?.data ?? "0x" });
    expect(deploy.args?.map((arg) => (typeof arg === "string" ? arg.toLowerCase() : arg))).toEqual([OWNER, 3n]);
  });

  it("sends nothing when no contract stands there and the build names no factory", async () => {
    const sent: string[] = [];
    await expect(new ProviderSweep(OWNER, chain(null), provider("0x", 5n), async (to) => { sent.push(to); return "0x"; }).sweep(SUB, 0, () => undefined)).rejects.toThrow(/does not know where sub-accounts/);
    expect(sent).toEqual([]);
  });
});
