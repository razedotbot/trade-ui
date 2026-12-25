/** The shapes of an address: Solana's (32 bytes in base58) and EVM's. */
export const isSolAddress = (s: string): boolean => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
export const isEvmAddress = (s: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(s);

/** The form two spellings of one address share: the API writes EVM addresses in
 *  lowercase, the vault with their checksum. Solana's are case-sensitive. */
export const addressKey = (s: string): string => (isEvmAddress(s) ? s.toLowerCase() : s);
