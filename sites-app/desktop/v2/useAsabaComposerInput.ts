import { useCallback, useState, type SetStateAction } from "react";

export function useAsabaComposerInput(sessionId: string) {
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const setInput = useCallback((change: SetStateAction<string>, targetSessionId = sessionId) => {
    setDrafts((current) => {
      const before = current.get(targetSessionId) ?? "";
      const value = typeof change === "function" ? change(before) : change;
      if (value === before) return current;
      const next = new Map(current);
      if (value) next.set(targetSessionId, value);
      else next.delete(targetSessionId);
      return next;
    });
  }, [sessionId]);
  return [drafts.get(sessionId) ?? "", setInput] as const;
}
