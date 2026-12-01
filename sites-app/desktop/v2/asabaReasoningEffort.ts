import type { AsabaReasoningEffort } from "../../app/asaba-agent-types";

export const DEFAULT_ASABA_REASONING_EFFORT: AsabaReasoningEffort = "low";

export const asabaReasoningLabels: Record<AsabaReasoningEffort, string> = {
  none: "思考：关",
  low: "思考：轻",
  high: "思考：深",
  max: "思考：极限",
};

export const asabaReasoningOptions = Object.entries(asabaReasoningLabels).map(([value, label]) => ({ value, label }));
