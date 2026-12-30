// Unsupported or malformed source conditions must block publication rather than
// silently changing which fields a visitor is required to complete.
type Rule = { fieldId?: unknown; operator?: unknown; value?: unknown };
type Condition = { actionType?: unknown; logicType?: unknown; rules?: unknown };
type Values = Readonly<Record<string, string | string[]>>;

export function visibleByCondition(raw: unknown, values: Values): boolean | null {
  if (raw === null || raw === undefined || raw === "") return true;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const condition = raw as Condition;
  if (!Array.isArray(condition.rules) || condition.rules.length === 0 ||
      !["all", "any"].includes(String(condition.logicType)) ||
      !["show", "hide"].includes(String(condition.actionType))) return null;
  const results = condition.rules.map((item: unknown): boolean | null => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const rule = item as Rule;
    if (!["string", "number"].includes(typeof rule.fieldId) ||
        !["string", "number"].includes(typeof rule.value) ||
        typeof rule.operator !== "string") return null;
    const id = String(rule.fieldId);
    if (!Object.hasOwn(values, id)) return null;
    const current = values[id];
    const candidates = Array.isArray(current) ? current : [current];
    const expected = String(rule.value);
    switch (rule.operator) {
      case "is": return candidates.includes(expected);
      case "isnot": return !candidates.includes(expected);
      case "contains": return candidates.some(value => value.includes(expected));
      case "starts_with": return candidates.some(value => value.startsWith(expected));
      case "ends_with": return candidates.some(value => value.endsWith(expected));
      case ">":
      case "<": {
        if (candidates.length !== 1 || !candidates[0].trim() || !expected.trim()) return null;
        const left = Number(candidates[0]);
        const right = Number(expected);
        if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
        return rule.operator === ">" ? left > right : left < right;
      }
      default: return null;
    }
  });
  // A missing input or unsupported operator is not treated as false, even
  // when another rule might otherwise determine the result.
  if (results.some(result => result === null)) return null;
  const matched = condition.logicType === "all" ? results.every(Boolean) : results.some(Boolean);
  return condition.actionType === "show" ? matched : !matched;
}
