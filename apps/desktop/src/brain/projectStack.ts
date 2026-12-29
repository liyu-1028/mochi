/**
 * projectStack —— 数据驱动的内在项目栈（S3-4，设计 §5.6、§14.3）。
 *
 * MVL 首批默认注册 `read_book`（看书：100 页/卷，跨会话持久化、无人时有界推进）；
 * 新增项目只需增加定义，不改决策或渲染引擎。
 */
import type { ProjectState } from "../api/selfStateClient";

export interface ProjectCatalogEntry {
  id: string;
  name: string;
  behaviorId: "read_book";
  unitLabel: string;
  targetUnits: number;
  /** 每分钟循环推进单位数 */
  unitsPerMinute: number;
}

export const MVL_PROJECT_CATALOG: readonly ProjectCatalogEntry[] = [
  {
    id: "read_book",
    name: "看书",
    behaviorId: "read_book",
    unitLabel: "页",
    targetUnits: 100,
    unitsPerMinute: 2.5,
  },
];

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 确保 MVL 默认项目已初始化进状态库项目列表（幂等）。 */
export function ensureDefaultProjects(
  projects: readonly ProjectState[],
  nowMs: number,
): ProjectState[] {
  const next = projects.map((p) => ({ ...p }));
  for (const def of MVL_PROJECT_CATALOG) {
    if (!next.some((p) => p.id === def.id)) {
      next.push({
        id: def.id,
        name: def.name,
        progress: 0,
        interest: 0.78,
        updatedAtMs: nowMs,
        status: "active",
        completedCount: 0,
      });
    }
  }
  return next;
}

export interface ProjectTickResult {
  projects: ProjectState[];
  completedNow: ProjectState | null;
}

/** 仅在对应项目行为的 `loop` 状态下推进进度，同时处理兴趣轻微衰减与他项兴趣恢复。 */
export function advanceProjects(
  projects: readonly ProjectState[],
  activeProjectId: string | null,
  dtSec: number,
  nowMs: number,
): ProjectTickResult {
  const safeDt = Math.min(Math.max(dtSec, 0), 3600);
  let completedNow: ProjectState | null = null;

  const updated = projects.map((proj) => {
    const copy = { ...proj };
    const def = MVL_PROJECT_CATALOG.find((d) => d.id === copy.id);
    if (!def) return copy;

    if (copy.id === activeProjectId) {
      const gained = (safeDt / 60) * def.unitsPerMinute;
      copy.progress += gained;
      copy.updatedAtMs = nowMs;
      // 持续进行会缓慢降低当下新鲜感（防无限死磕），最低保底 0.25
      copy.interest = clamp(copy.interest - (safeDt / 3600) * 0.25, 0.25, 1);
      if (copy.progress >= def.targetUnits) {
        copy.completedCount += Math.floor(copy.progress / def.targetUnits);
        copy.progress = Number((copy.progress % def.targetUnits).toFixed(1));
        copy.interest = clamp(copy.interest + 0.12, 0.35, 0.9);
        completedNow = { ...copy };
      } else {
        copy.progress = Number(copy.progress.toFixed(2));
      }
    } else {
      // 未进行时兴趣缓慢恢复
      copy.interest = clamp(copy.interest + (safeDt / 3600) * 0.18, 0.25, 0.95);
    }
    return copy;
  });

  return { projects: updated, completedNow };
}

/** 生成当前项目的自然中文进度短语（用于“你在干嘛”回答与状态面板）。 */
export function describeProjectProgress(project: ProjectState | undefined): string {
  if (!project) return "暂时没有在做特别的事";
  const page = Math.max(1, Math.floor(project.progress));
  if (project.completedCount > 0) {
    return `在${project.name}（已经读完 ${project.completedCount} 本，这本看到第 ${page} 页）`;
  }
  return `在${project.name}（看到第 ${page} 页）`;
}
