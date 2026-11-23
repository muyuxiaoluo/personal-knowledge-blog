import { resolveSleepMinutes } from "./health-helpers";
import type { HealthDailyLog, HealthMeal, HealthMealSlot, MealStructureTag } from "./health-types";
import { mealSlotAt } from "./meal-photo";

const starch = /米饭|杂粮饭|糙米|白米|盖饭|炒饭|拌饭|饭团|(?:^|[^吃午晚早])饭$|面条|[拉拌汤炒泡牛肉刀削担担意炸酱凉]面|馒头|面包|米粉|河粉|粥|燕麦|玉米|红薯|土豆|马铃薯|饺子|包子/;
const protein = /鸡胸|鸡腿|鸡翅|鸡肉|鸡蛋|煎蛋|炒蛋|水煮蛋|牛肉|牛排|猪肉|瘦肉|排骨|鱼|虾|豆腐|豆浆|豆干|毛豆|牛奶|酸奶/;
const greens = /绿叶菜|青菜|小白菜|大白菜|娃娃菜|菠菜|生菜|油麦菜|空心菜|油菜|芥蓝|西兰花|菜心|芹菜|小青菜/;
const vegetables = /蔬菜|花菜|青椒|彩椒|番茄|西红柿|黄瓜|胡萝卜|白萝卜|洋葱|茄子|冬瓜|丝瓜|西葫芦|蘑菇|香菇|白菜|卷心菜|包菜|藕/;
const clock = /(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/;
const mealNames: ReadonlyArray<readonly [RegExp, HealthMealSlot]> = [
  [/^(?:早餐|早饭)/, "breakfast"],
  [/^(?:午餐|午饭|中饭)/, "lunch"],
  [/^(?:晚餐|晚饭)/, "dinner"],
  [/^(?:加餐|点心|夜宵|宵夜)/, "snack"],
];

export function inferDietStructure(meal: Pick<HealthMeal, "description" | "slot" | "eatenAt">): MealStructureTag[] {
  const tags: MealStructureTag[] = [];
  // Remove explicit negation and seasonings, which do not indicate a vegetable serving.
  const food = meal.description.replace(/；结构[：:][^\r\n]*/g, "")
    .replace(/(?:没有|没吃|没加|不加|不要|去掉|未见|无)[^，、。；\s]+/g, "")
    .replace(/香菜|葱花/g, "");
  const hasStarch = starch.test(food);
  // A named meat in a bowl of noodles leaves the amount of protein uncertain.
  const visibleProtein = protein.test(food.replace(/(?:牛肉|鸡肉|排骨|虾仁|鱼片)(?:汤|拌|拉)?面(?:条)?/g, ""));
  const mixedProtein = protein.test(food);
  const hasGreens = greens.test(food);
  const hasVegetables = hasGreens || vegetables.test(food);

  if (hasStarch && (!hasVegetables || !mixedProtein)) tags.push("碳水为主");
  if ((hasStarch || mixedProtein || hasVegetables) && !hasGreens) tags.push("缺绿叶菜");
  if (visibleProtein) tags.push("蛋白充足");
  else if ((hasStarch || hasVegetables) && !mixedProtein) tags.push("蛋白偏少");
  if (hasVegetables) tags.push("蔬菜充足");
  if (hasStarch && visibleProtein && hasVegetables && /清蒸|清炒|水煮|白灼|清淡/.test(food) &&
    !/油炸|红烧|重油|肥肉/.test(food)) tags.push("清淡均衡");

  if (meal.eatenAt && meal.slot === "dinner" && meal.eatenAt >= "20:30") tags.push("晚餐偏晚");
  if (meal.slot === "snack" && ((meal.eatenAt && (meal.eatenAt >= "21:30" || meal.eatenAt < "05:00")) ||
    /夜宵|宵夜/.test(meal.description))) tags.push("夜宵/偏晚加餐");
  return tags;
}

export function dietStructureForMeal(meal: HealthMeal) {
  return meal.structureTags ?? inferDietStructure(meal);
}

export function parseQuickMeal(input: string, now: Date) {
  const time = clock.exec(input);
  const defaultTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const eatenAt = time ? `${time[1].padStart(2, "0")}:${time[2]}` : defaultTime;
  const text = input.replace(clock, " ").trim();
  const named = mealNames.find(([prefix]) => prefix.test(text));
  const description = (named ? text.replace(named[0], "") : text).replace(/^[\s:：,，]+|[\s:：,，]+$/g, "");
  if (!description) return null;
  return {
    slot: named?.[1] ?? mealSlotAt(eatenAt),
    eatenAt,
    description: named?.[1] === "snack" && /^(?:夜宵|宵夜)/.test(text) ? `夜宵：${description}` : description,
  };
}

export function healthDaysAgo(date: string, days: number) {
  const time = new Date(`${date}T00:00:00Z`);
  time.setUTCDate(time.getUTCDate() - days);
  return time.toISOString().slice(0, 10);
}

export function summarizeHealthWeek(logs: HealthDailyLog[], meals: HealthMeal[], today: string) {
  const start = healthDaysAgo(today, 6);
  const inWeek = ({ date }: { date: string }) => start <= date && date <= today;
  const recent = logs.filter(inWeek);
  const recordedMeals = meals.filter((meal) => inWeek(meal) && meal.description.trim());
  const taggedMeals = recordedMeals.map((meal) => ({ meal, tags: dietStructureForMeal(meal) }));
  const average = (values: (number | null)[]) => {
    const recorded = values.filter((value): value is number => value !== null);
    return recorded.length ? Math.round(recorded.reduce((sum, value) => sum + value, 0) / recorded.length) : null;
  };
  return {
    averageSleep: average(recent.map(resolveSleepMinutes)),
    averageSteps: average(recent.map((item) => item.steps)),
    mealCount: recordedMeals.length,
    mealsWithoutVegetables: taggedMeals.filter(({ tags }) => tags.includes("缺绿叶菜") && !tags.includes("蔬菜充足")).length,
    lateDinnerDays: new Set(taggedMeals.filter(({ meal, tags }) => meal.slot === "dinner" && tags.includes("晚餐偏晚"))
      .map(({ meal }) => meal.date)).size,
    feelings: recent.filter((item) => item.feelingTags.length)
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((item) => ({ date: item.date, tags: item.feelingTags, sleepMinutes: resolveSleepMinutes(item) })),
  };
}
