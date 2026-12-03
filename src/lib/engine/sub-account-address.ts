/**
 * A sub-account's address as the engine derives it: `CREATE2(factory, keccak256(abi.encode(owner, index)), init-code hash)`,
 * the clone's init code being the EIP-1167 minimal proxy around the factory's one implementation, which stands at the
 * factory's own CREATE address for nonce 1 (monkey-trading/console#577). The console needs no node for it.
 */

import { concatHex, encodeAbiParameters, getAddress, getContractAddress, keccak256, type Hex } from "viem";

import { MAX_SUB_ACCOUNTS } from "../sub-accounts";

const CLONE_PREFIX: Hex = "0x3d602d80600a3d3981f3363d3d373d3d3d363d73";
const CLONE_SUFFIX: Hex = "0x5af43d82803e903d91602b57fd5bf3";

/** The factory's implementation: the contract its constructor created, at its CREATE address for nonce 1. */
export const implementationOf = (factory: string): Hex => getContractAddress({ from: getAddress(factory), nonce: 1n }).toLowerCase() as Hex;

/** The keccak256 of the init code every clone of `factory` deploys with. */
export const cloneInitCodeHash = (factory: string): Hex => keccak256(concatHex([CLONE_PREFIX, implementationOf(factory), CLONE_SUFFIX]));

/** The address of `owner`'s sub-account `index` under `factory`, in lower case, whether or not it is deployed. */
export function subAccountAddress(factory: string, owner: string, index: number, initCodeHash: Hex = cloneInitCodeHash(factory)): string {
  const salt = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [getAddress(owner), BigInt(index)]));
  return getContractAddress({ opcode: "CREATE2", from: getAddress(factory), salt, bytecodeHash: initCodeHash }).toLowerCase();
}

/** The addresses of all the sub-accounts `owner` may open, by index. */
export const derivedSubAccounts = (factory: string, owner: string): { index: number; account: string }[] =>
  Array.from({ length: MAX_SUB_ACCOUNTS }, (_, index) => ({ index, account: subAccountAddress(factory, owner, index) }));
