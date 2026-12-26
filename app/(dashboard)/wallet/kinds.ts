/** Vendor kinds and their labels (used by the server page and the browser dialogs). */
export const KINDS: Record<string, string> = { tuck_shop: "Tuck shop", canteen: "Canteen", bookshop: "Bookshop", other: "Other" };
export const kindLabel = (k: string) => KINDS[k] ?? "Shop";
