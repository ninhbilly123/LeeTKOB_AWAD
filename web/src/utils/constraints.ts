const BAN_LIST_PREFIX_RE = /^\s*do\s+not\s+(?:use|call)\b/i;
const BACKTICK_ITEM_RE = /`([^`]+)`/g;

/**
 * Mirrors checker/src/hard_rules.py and gateway/src/labs/constraint-metadata.util.ts:
 * Extracts unique backtick-quoted banned symbols from a "Do not use / Do not call" constraint.
 */
export function parseBanListFromConstraintText(text: string): string[] {
  if (!BAN_LIST_PREFIX_RE.test(text)) {
    return [];
  }
  const items: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(BACKTICK_ITEM_RE)) {
    const item = match[1].trim();
    if (item.length > 0 && !seen.has(item)) {
      seen.add(item);
      items.push(item);
    }
  }
  return items;
}
