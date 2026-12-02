import { formatUnits, type Address } from "viem";

/** Lendora Treasury on Arc mainnet. Fees are plain ERC-20 transfers. */
export const PROTOCOL_TREASURY =
  "0x59eA806D4F33c48C68C400392D8D5754621Ea5dd" as const;

/** Peach custom fee. Peach keeps 20% of this fee; Treasury receives the rest. */
export const SWAP_FEE_BPS = 10;

/** 0.10% of a MultiSend batch, with a 0.05 token minimum. */
export const MULTISEND_FEE_BPS = 10;
export const MULTISEND_MIN_FEE = 50_000n;

/** Flat USDC to open a Lendrop. */
export const LENDROP_FEE = 300_000n;

/** Taken on top of a pay-request settlement, in the same token. */
export const PAY_REQUEST_FEE_BPS = 25;

/** Flat token fee when a Spoken pay plan is created. */
export const SPOKEN_CREATE_FEE = 250_000n;

/** Buyer pays this on top of a name's listed price. The seller receives the list price. */
export const NAME_SALE_FEE_BPS = 250;

export function feeFromBps(amount: bigint, bps: number) {
  if (amount <= 0n || bps <= 0) return 0n;
  return (amount * BigInt(bps)) / 10_000n;
}

export function multiSendFee(total: bigint) {
  const proportional = feeFromBps(total, MULTISEND_FEE_BPS);
  if (total <= 0n) return 0n;
  return proportional > MULTISEND_MIN_FEE ? proportional : MULTISEND_MIN_FEE;
}

export function formatTokenFee(amount: bigint) {
  return Number(formatUnits(amount, 6)).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

export function isTreasury(address: string) {
  return address.toLowerCase() === PROTOCOL_TREASURY.toLowerCase();
}

export type FeeToken = Address;
