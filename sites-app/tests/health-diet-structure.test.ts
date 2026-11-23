import assert from "node:assert/strict";
import test from "node:test";
import { dietStructureForMeal, inferDietStructure, parseQuickMeal, summarizeHealthWeek } from "../app/health-diet-structure";
import { analyzeHealthDay } from "../app/health-helpers";
import { emptyHealthDailyLog, emptyHealthProfile, type HealthMeal } from "../app/health-types";

test("one-line meal input infers local meal times and recognizes staple, protein and vegetable clues", () => {
  const noon = new Date(2026, 10, 23, 12, 9);
  const noodles = parseQuickMeal("午饭三两牛肉面", noon)!;
  assert.deepEqual(noodles, { slot: "lunch", eatenAt: "12:09", description: "三两牛肉面" });
  assert.deepEqual(inferDietStructure(noodles), ["碳水为主", "缺绿叶菜"]);

  const lateDinner = parseQuickMeal("晚饭 21:10 米饭土豆丝", noon)!;
  assert.deepEqual(lateDinner, { slot: "dinner", eatenAt: "21:10", description: "米饭土豆丝" });
  assert.deepEqual(inferDietStructure(lateDinner), ["碳水为主", "缺绿叶菜", "蛋白偏少", "晚餐偏晚"]);
  assert.deepEqual(analyzeHealthDay(emptyHealthProfile, emptyHealthDailyLog("2026-11-23"),
    [{ ...lateDinner, date: "2026-11-23", updatedAt: "" }]).mealSignals, ["主食"]);
  assert.deepEqual(inferDietStructure(parseQuickMeal("鸡胸肉西兰花糙米", noon)!), ["蛋白充足", "蔬菜充足"]);
  assert.ok(inferDietStructure(parseQuickMeal("23:20 夜宵鸡蛋", noon)!).includes("夜宵/偏晚加餐"));
  assert.ok(!inferDietStructure(parseQuickMeal("晚餐20:29 盖饭，没有白菜", noon)!).includes("蔬菜充足"));
  assert.deepEqual(inferDietStructure(parseQuickMeal("没记清", noon)!), []);
  assert.equal(parseQuickMeal("午餐 12:00", noon), null);
});

test("local seven-day summary ignores unrecorded metrics and honors edited or hidden meal tags", () => {
  const today = "2026-11-23";
  const logs = [
    { ...emptyHealthDailyLog(today), sleepMinutes: 420, steps: 6_000, feelingTags: ["有点困" as const] },
    { ...emptyHealthDailyLog("2026-11-18"), sleepStart: "23:00", sleepEnd: "07:00", steps: 0 },
    emptyHealthDailyLog("2026-11-17"),
    { ...emptyHealthDailyLog("2026-11-16"), steps: 50_000 },
  ];
  const meals: HealthMeal[] = [
    { date: today, slot: "dinner", eatenAt: "21:10", description: "米饭土豆丝", updatedAt: "" },
    { date: today, slot: "lunch", eatenAt: "12:00", description: "面条", structureTags: ["晚餐偏晚", "蔬菜充足"], updatedAt: "" },
    { date: "2026-11-17", slot: "dinner", eatenAt: "22:00", description: "米饭", structureTags: [], updatedAt: "" },
    { date: "2026-11-16", slot: "dinner", eatenAt: "22:00", description: "米饭", updatedAt: "" },
  ];
  assert.deepEqual(dietStructureForMeal(meals[2]), []);
  assert.deepEqual(summarizeHealthWeek(logs, meals, today), {
    averageSleep: 450, averageSteps: 3000, mealCount: 3, mealsWithoutVegetables: 1, lateDinnerDays: 1,
    feelings: [{ date: today, tags: ["有点困"], sleepMinutes: 420 }],
  });
});
