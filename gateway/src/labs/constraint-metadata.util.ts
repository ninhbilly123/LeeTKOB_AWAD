const BAN_LIST_PREFIX_RE = /^\s*do\s+not\s+(?:use|call)\b/i;
const BACKTICK_ITEM_RE = /`([^`]+)`/g;

export interface DerivedConstraintMetadata {
  checkType: 'HARD_RULE' | 'LLM';
  banPatterns: string[];
}

/**
 * Mirrors checker/src/hard_rules.py (Proposal §2.1):
 * A constraint is a deterministic AST hard rule iff its text starts with
 * "Do not use" or "Do not call" and lists one or more backtick-quoted symbols.
 */
export function parseBanListFromConstraintText(text: string): string[] | null {
  if (!BAN_LIST_PREFIX_RE.test(text)) {
    return null;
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
  return items.length > 0 ? items : null;
}

export function deriveConstraintMetadataFromText(text: string): DerivedConstraintMetadata {
  const parsed = parseBanListFromConstraintText(text);
  if (parsed) {
    return { checkType: 'HARD_RULE', banPatterns: parsed };
  }
  return { checkType: 'LLM', banPatterns: [] };
}
