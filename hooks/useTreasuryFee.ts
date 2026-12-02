"use client";

import { useCallback } from "react";
import { erc20Abi, type Address, type Hash } from "viem";
import { usePublicClient } from "wagmi";
import { useArcLendContractWrite } from "@/hooks/useArcLendContractWrite";
import { PROTOCOL_TREASURY } from "@/lib/protocolFees";

function resultHash(result: unknown): Hash | undefined {
  if (typeof result === "string") return result as Hash;
  if (result && typeof result === "object" && "hash" in result) {
    const hash = (result as { hash?: unknown }).hash;
    if (typeof hash === "string") return hash as Hash;
  }
  return undefined;
}

/** Sends a protocol fee to Treasury and waits for the receipt. */
export function useTreasuryFee() {
  const write = useArcLendContractWrite();
  const publicClient = usePublicClient({ chainId: 5042 });

  return useCallback(
    async (token: Address, amount: bigint) => {
      if (amount <= 0n) return;
      const hash = resultHash(
        await write.writeContractAsync({
          chainId: 5042,
          address: token,
          abi: erc20Abi,
          functionName: "transfer",
          args: [PROTOCOL_TREASURY, amount],
        }),
      );
      if (hash && publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
    },
    [publicClient, write],
  );
}
