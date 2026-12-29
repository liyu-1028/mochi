/**
 * offlineSim —— 启动时离线有界模拟与防模板化摘要（S3-4，设计 §7）。
 *
 * 按离线时长（上限封顶 24 小时）有界推进精力恢复、看书项目进度与慢层情绪回归，
 * 产出结构化事实与多变体轮换的自然中文提示（避免“第 N 只纸飞机”式机械计数器感）。
 */
import type { SelfState } from "../api/selfStateClient";
import { advanceProjects, ensureDefaultProjects } from "./projectStack";
import { baselinePadFromParams, resolveEffectiveParams } from "./personality";

export const MAX_OFFLINE_SIM_MS = 24 * 60 * 60 * 1000;

export interface OfflineSimulationResult {
  state: SelfState;
  offlineMs: number;
  simulatedMs: number;
  pagesRead: number;
  booksCompleted: number;
  summary: string | null;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const READ_VARIANTS = [
  (pages: number) => `刚才一个人安静翻了 ${pages} 页书`,
  (pages: number) => `你不在的时候顺手把书往后看了 ${pages} 页`,
  (pages: number) => `趁空闲把书又翻过去了 ${pages} 页`,
];

const REST_VARIANTS = [
  "刚刚小憩了一会儿，精神恢复了不少",
  "趁这阵子安静歇息了一下",
  "刚才打了个盹，现在清醒多了",
];

export function simulateOfflinePeriod(
  prev: SelfState,
  nowMs: number,
  seed = 1,
): OfflineSimulationResult {
  const rawOfflineMs = Math.max(0, nowMs - (prev.lastSeenAtMs || nowMs));
  const simulatedMs = Math.min(rawOfflineMs, MAX_OFFLINE_SIM_MS);
  const next: SelfState = structuredClone(prev);
  next.projects = ensureDefaultProjects(next.projects, nowMs);
  next.lastSeenAtMs = nowMs;

  // 离线不足 5 分钟不触发离线叙事推进
  if (simulatedMs < 5 * 60 * 1000) {
    return {
      state: next,
      offlineMs: rawOfflineMs,
      simulatedMs,
      pagesRead: 0,
      booksCompleted: 0,
      summary: null,
    };
  }

  const hours = simulatedMs / 3_600_000;

  // 1. 精力向舒适水平恢复（长离线如隔夜休息后精力充沛）
  next.needs.energy = Number(clamp(next.needs.energy + hours * 14, 25, 92).toFixed(1));
  // 2. 社交欲随离线温和抬升（绝不越界）
  next.needs.social = Number(clamp(next.needs.social + hours * 6, 15, 80).toFixed(1));
  // 3. 好奇心略微回升
  next.needs.curiosity = Number(clamp(next.needs.curiosity + hours * 5, 25, 85).toFixed(1));

  // 4. 慢层情绪平滑回归人格基线
  const effParams = resolveEffectiveParams(next.personality);
  const basePad = baselinePadFromParams(effParams);
  const alpha = 1 - Math.exp(-hours / 3);
  next.mood.slow.p = Number((next.mood.slow.p + (basePad.p - next.mood.slow.p) * alpha).toFixed(3));
  next.mood.slow.a = Number((next.mood.slow.a + (basePad.a - next.mood.slow.a) * alpha).toFixed(3));
  next.mood.slow.d = Number((next.mood.slow.d + (basePad.d - next.mood.slow.d) * alpha).toFixed(3));
  next.mood.fast = { p: 0, a: 0, d: 0 };

  // 5. 若看书项目仍有兴趣，分配离线时间中的约 25%（上限 45 分钟等效阅读）温和推进书页
  const book = next.projects.find((p) => p.id === "read_book");
  let pagesRead = 0;
  let booksCompleted = 0;
  if (book && book.interest >= 0.35 && next.needs.energy >= 40) {
    const readSec = Math.min(45 * 60, (simulatedMs / 1000) * 0.25);
    const beforePages = book.progress + book.completedCount * 100;
    const beforeDone = book.completedCount;
    const res = advanceProjects(next.projects, "read_book", readSec, nowMs);
    next.projects = res.projects;
    const afterBook = next.projects.find((p) => p.id === "read_book")!;
    pagesRead = Math.max(
      0,
      Math.round(afterBook.progress + afterBook.completedCount * 100 - beforePages),
    );
    booksCompleted = Math.max(0, afterBook.completedCount - beforeDone);
  }

  let summary: string | null = null;
  const pickIdx = Math.abs(Math.floor(seed + next.sessionCount)) % READ_VARIANTS.length;
  if (booksCompleted > 0) {
    summary = `刚才静下心把那本书看完了一本，又翻开了新的一本`;
  } else if (pagesRead >= 3) {
    summary = READ_VARIANTS[pickIdx](pagesRead);
  } else if (hours >= 1.5) {
    summary = REST_VARIANTS[pickIdx % REST_VARIANTS.length];
  }

  return {
    state: next,
    offlineMs: rawOfflineMs,
    simulatedMs,
    pagesRead,
    booksCompleted,
    summary,
  };
}
