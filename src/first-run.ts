// Which design a new vault gets. No "obsidian" import, so node can test it.
import type { DesignName } from "./render/contract";

/** The only thing stored: how many vaults on this computer have had a design. No names or paths. */
export const VAULT_COUNT_KEY = "second-sight-vault-count";

const FIRST_DESIGN: DesignName = "jupiter";

export type CountStorage = Pick<Storage, "getItem" | "setItem">;

/** The next design in turn: the listed order of `labels`, started at jupiter. Jupiter if storage throws. */
export function nextDesign(storage: CountStorage, labels: Record<DesignName, string>): DesignName {
  const listed = Object.keys(labels) as DesignName[];
  const start = listed.indexOf(FIRST_DESIGN);
  const order = [...listed.slice(start), ...listed.slice(0, start)];
  try {
    const saved = storage.getItem(VAULT_COUNT_KEY) ?? "";
    const count = /^\d+$/.test(saved) && Number.isSafeInteger(Number(saved)) ? Number(saved) : 0;
    storage.setItem(VAULT_COUNT_KEY, String(count + 1));
    return order[count % order.length];
  } catch {
    return FIRST_DESIGN;
  }
}
