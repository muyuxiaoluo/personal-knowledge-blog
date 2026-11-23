import { useState, type Dispatch, type SetStateAction } from "react";
import { dietStructureForMeal, inferDietStructure, parseQuickMeal } from "../app/health-diet-structure";
import { healthMealSlots, mealStructureTags, type HealthMeal, type HealthMealSlot } from "../app/health-types";
import { Button } from "./DesktopControls";

export type MealDraft = Pick<HealthMeal, "eatenAt" | "description" | "structureTags">;
export type MealDrafts = Record<HealthMealSlot, MealDraft>;

export function mealsToDrafts(meals: HealthMeal[]): MealDrafts {
  const drafts: MealDrafts = {
    breakfast: { eatenAt: "", description: "", structureTags: null },
    lunch: { eatenAt: "", description: "", structureTags: null },
    dinner: { eatenAt: "", description: "", structureTags: null },
    snack: { eatenAt: "", description: "", structureTags: null },
  };
  meals.forEach(({ slot, eatenAt, description, structureTags }) => {
    drafts[slot] = { eatenAt, description, structureTags: structureTags ?? null };
  });
  return drafts;
}

export function draftsToMeals(date: string, drafts: MealDrafts): HealthMeal[] {
  return healthMealSlots.map(({ value }) => ({ date, slot: value, ...drafts[value], updatedAt: "" }));
}

export function HealthMealEntry({ date, meals, setDrafts, onRecord }: {
  date: string;
  meals: HealthMeal[];
  setDrafts: Dispatch<SetStateAction<MealDrafts>>;
  onRecord: (meal: HealthMeal) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const preview = parseQuickMeal(text, new Date());
  const previewTags = preview ? inferDietStructure(preview) : [];

  async function record() {
    const next = parseQuickMeal(text, new Date());
    if (!next || pending) return;
    setPending(true);
    try {
      if (await onRecord({ ...next, date, updatedAt: "" })) setText("");
    } finally {
      setPending(false);
    }
  }

  function edit(slot: HealthMealSlot, patch: Partial<MealDraft>) {
    setDrafts((current) => ({ ...current, [slot]: { ...current[slot], ...patch } }));
  }

  return <div className="health-meal-entry">
    <div className="health-quick-meal">
      <input aria-label="一句话记一餐" placeholder="例如：晚饭 21:10 米饭土豆丝" value={text} maxLength={1000}
        onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void record();
          }
        }} />
      <Button type="button" variant="primary" disabled={!preview || pending} onClick={() => void record()}>记下这餐</Button>
    </div>
    {preview && <div className="health-meal-preview">
      <span>{healthMealSlots.find(({ value }) => value === preview.slot)?.label} · {preview.eatenAt}</span>
      <DietTags tags={previewTags} />
    </div>}
    {meals.filter((meal) => meal.description.trim()).map((meal) => <div key={meal.slot} className="health-recorded-meal">
      <strong>{healthMealSlots.find(({ value }) => value === meal.slot)?.label} {meal.eatenAt}</strong>
      <p>{meal.description}</p>
      <DietTags tags={dietStructureForMeal(meal)} />
    </div>)}
    <details className="health-meal-details">
      <summary>编辑餐次、时间与结构标签</summary>
      <div className="health-meal-list">
        {meals.map((meal) => {
          const label = healthMealSlots.find(({ value }) => value === meal.slot)?.label;
          const tags = dietStructureForMeal(meal);
          return <div className="health-meal-row" key={meal.slot}>
            <strong>{label}</strong>
            <input type="time" aria-label={`${label}时间`} value={meal.eatenAt}
              onChange={(event) => edit(meal.slot, { eatenAt: event.target.value })} />
            <textarea rows={2} aria-label={`${label}餐食记录`} value={meal.description}
              onChange={(event) => edit(meal.slot, { description: event.target.value })} />
            {meal.description.trim() && <div className="health-tags health-meal-edit-tags" role="group" aria-label={`${label}结构标签`}>
              {mealStructureTags.map((tag) => <Button key={tag} type="button" size="small"
                variant={tags.includes(tag) ? "primary" : "quiet"} aria-pressed={tags.includes(tag)} onClick={() => edit(meal.slot, {
                  structureTags: tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag],
                })}>{tag}</Button>)}
              {meal.structureTags != null && <Button type="button" size="small" variant="ghost"
                onClick={() => edit(meal.slot, { structureTags: null })}>恢复自动判断</Button>}
            </div>}
          </div>;
        })}
      </div>
    </details>
  </div>;
}

export function DietTags({ tags }: { tags: ReturnType<typeof inferDietStructure> }) {
  return tags.length ? <div className="health-tags">{tags.map((tag) => <span key={tag}>{tag}</span>)}</div> : null;
}
