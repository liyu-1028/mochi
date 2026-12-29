/**
 * relationModel —— 桌面端唯一真相源关系模型与拒绝/修复边界（S3-4，设计 §5.7）。
 *
 * 变量：familiarity（慢）、trust（慢）、closeness（快）。
 * 严守反情感操控护栏（§12）：拒绝永远温和可读且留有修复路径，绝不升级为指责或愧疚。
 */
import type { RelationState } from "../api/selfStateClient";

export type RelationEventKind =
  | "pet_head"
  | "poke_single"
  | "poke_repeated"
  | "user_replied"
  | "proactive_ignored"
  | "refusal_respected"
  | "repair_soothe";

export interface RelationUpdateResult {
  relation: RelationState;
  rule: string;
  summary: string;
  delta: { familiarity: number; trust: number; closeness: number };
  /** 是否应解除当前赌气拒绝态 */
  clearsAnnoyedRefusal: boolean;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function updateRelation(
  prev: RelationState,
  event: RelationEventKind,
  nowMs: number,
): RelationUpdateResult {
  let df = 0;
  let dt = 0;
  let dc = 0;
  let ignored = prev.ignoredProactiveCount;
  const rule: string = event;
  let summary = "";
  let clearsAnnoyedRefusal = false;

  switch (event) {
    case "pet_head":
      df = 0.6;
      dt = 0.8;
      dc = 3.2;
      ignored = 0;
      summary = "被轻抚头顶，亲密度与信任度提升";
      clearsAnnoyedRefusal = true;
      break;
    case "poke_single":
      df = 0.2;
      dt = prev.closeness >= 50 ? 0.1 : -0.3;
      dc = prev.closeness >= 50 ? 0.5 : -1.0;
      summary = prev.closeness >= 50 ? "亲近时被轻戳，略带玩闹" : "疏远时被戳，略有戒备";
      break;
    case "poke_repeated":
      df = 0.1;
      dt = -1.8;
      dc = -5.5;
      summary = "被连续反复戳击，亲密度下降并表现出被打扰";
      break;
    case "user_replied":
      df = 0.8;
      dt = 1.0;
      dc = 2.8;
      ignored = 0;
      summary = "得到用户回应，熟悉度与亲密度上升";
      clearsAnnoyedRefusal = true;
      break;
    case "proactive_ignored":
      df = 0;
      dt = -0.4;
      dc = -2.2;
      ignored = prev.ignoredProactiveCount + 1;
      summary = "主动搭话未获回应，略微收敛";
      break;
    case "refusal_respected":
      df = 0.3;
      dt = 1.6;
      dc = 1.2;
      summary = "拒绝边界被尊重，信任度上升";
      break;
    case "repair_soothe":
      df = 0.4;
      dt = 1.2;
      dc = 4.0;
      ignored = 0;
      summary = "接受安抚，心情和好";
      clearsAnnoyedRefusal = true;
      break;
  }

  const next: RelationState = {
    familiarity: Number(clamp(prev.familiarity + df, 0, 100).toFixed(2)),
    trust: Number(clamp(prev.trust + dt, 0, 100).toFixed(2)),
    closeness: Number(clamp(prev.closeness + dc, 0, 100).toFixed(2)),
    ignoredProactiveCount: ignored,
    lastInteractionMs: nowMs,
  };

  return {
    relation: next,
    rule,
    summary,
    delta: { familiarity: df, trust: dt, closeness: dc },
    clearsAnnoyedRefusal,
  };
}

export function relationTierWord(relation: RelationState): "初识" | "熟悉" | "亲近" {
  const score = relation.familiarity * 0.4 + relation.trust * 0.35 + relation.closeness * 0.25;
  if (score >= 65) return "亲近";
  if (score >= 35) return "熟悉";
  return "初识";
}
