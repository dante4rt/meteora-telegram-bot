import { Keypair, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { config } from "../config";

let keypair: Keypair | null = null;

function getKeypair(): Keypair {
  if (keypair) return keypair;

  const key = config.solanaPrivateKey;
  if (!key) {
    throw new Error("SOLANA_PRIVATE_KEY not set. Required for /close.");
  }

  keypair = Keypair.fromSecretKey(bs58.decode(key));

  // Verify it matches the configured wallet
  const derivedAddress = keypair.publicKey.toBase58();
  if (derivedAddress !== config.wallet) {
    throw new Error(
      `Private key doesn't match WALLET_ADDRESS. Key derives ${derivedAddress}, expected ${config.wallet}`,
    );
  }

  console.info("[Signer] Keypair loaded, matches wallet address");
  return keypair;
}

/**
 * Sign an array of base64-encoded Solana transactions with the user's keypair.
 * Returns the signed transactions as base64 strings.
 */
export function signTransactions(base64Txs: string[]): string[] {
  const kp = getKeypair();

  return base64Txs.map((txBase64, i) => {
    const txBuffer = Buffer.from(txBase64, "base64");
    const tx = VersionedTransaction.deserialize(txBuffer);

    tx.sign([kp]);

    const signed = Buffer.from(tx.serialize()).toString("base64");
    console.info(`[Signer] Signed transaction ${i + 1}/${base64Txs.length}`);
    return signed;
  });
}
