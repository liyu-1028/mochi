/**
 * appraisal —— 情境/关系/人格敏感的事件评价模型（S2-3，设计 §5.3）。
 *
 * 同一事件在不同关系亲密度、不同当前活动（正忙/疲惫/空闲）和不同人格下
 * 产生截然不同且完全可溯源的 PAD 扰动与离散脉冲：
 * - 例如被戳：亲密且空闲时偏玩闹/惊讶；疏远、正在专注项目或连戳≥3次时转为烦躁/生气。
 */
import type { PadVector, RelationState } from "../api/selfStateClient";
import type { EmotionPrototype } from "../character/vrm/expressionPrototypes";

export type AppraisalEventKind =
  | "pet_head"
  | "poke"
  | "drag_start"
  | "drag_land"
  | "praise"
  | "ignored_proactive"
  | "user_returned"
  | "interrupted_project"
  | "startle"
  | "user_replied";

export interface AppraisalContext {
  relation: Pick<RelationState, "familiarity" | "trust" | "closeness">;
  /** 当前精力 0..100 */
  energy: number;
  /** 是否正在忙自己的项目 */
  busyWithProject?: boolean;
  /** 短时间连续重复次数（如 10s 内连戳次数） */
  repeatCount?: number;
}

export interface AppraisalOutcome {
  delta: PadVector;
  salience: number;
  rule: string;
  summary: string;
  pulse?: { prototype: EmotionPrototype; intensity: number; halfLifeSec?: number };
}

export function appraiseEvent(kind: AppraisalEventKind, ctx: AppraisalContext): AppraisalOutcome {
  const close = ctx.relation.closeness / 100; // 0..1
  const trust = ctx.relation.trust / 100;
  const repeat = ctx.repeatCount ?? 1;
  const tired = ctx.energy < 25;

  switch (kind) {
    case "pet_head": {
      if (close < 0.25 && trust < 0.35) {
        return {
          delta: { p: 0.08, a: 0.22, d: -0.2 },
          salience: 0.35,
          rule: "pet_head_shy_stranger",
          summary: "还不算很熟就被摸头，有点害羞紧张",
          pulse: { prototype: "shy", intensity: 0.72, halfLifeSec: 2.2 },
        };
      }
      return {
        delta: { p: 0.28 + close * 0.14, a: -0.05, d: 0.05 },
        salience: 0.45,
        rule: "pet_head_warm",
        summary: "被轻抚头顶，感到亲昵放松",
        pulse: { prototype: "affectionate", intensity: 0.75, halfLifeSec: 2.4 },
      };
    }

    case "poke": {
      if (repeat >= 3 || ctx.busyWithProject || tired) {
        return {
          delta: { p: -0.34, a: 0.32, d: 0.2 },
          salience: 0.6,
          rule: repeat >= 3 ? "poke_repeated_annoyed" : "poke_busy_or_tired",
          summary: repeat >= 3 ? `被连续戳了 ${repeat} 次，有点烦躁` : "正忙或犯困时被戳，被打扰了",
          pulse: {
            prototype: repeat >= 4 ? "angry" : "annoyed",
            intensity: 0.78,
            halfLifeSec: 2.5,
          },
        };
      }
      if (close >= 0.55) {
        return {
          delta: { p: 0.12, a: 0.35, d: -0.05 },
          salience: 0.25,
          rule: "poke_playful_close",
          summary: "关系亲近时被轻戳，带着小惊讶和玩闹感",
          pulse: { prototype: "surprised", intensity: 0.62, halfLifeSec: 1.1 },
        };
      }
      return {
        delta: { p: -0.14, a: 0.38, d: -0.18 },
        salience: 0.35,
        rule: "poke_guarded",
        summary: "突然被戳了一下，略显警觉与不满",
        pulse: { prototype: "surprised", intensity: 0.75, halfLifeSec: 1.2 },
      };
    }

    case "drag_start":
      return {
        delta: { p: close >= 0.5 ? -0.04 : -0.16, a: 0.42, d: -0.35 },
        salience: 0.3,
        rule: "drag_lifted",
        summary: "被突然拎起移动",
        pulse: { prototype: "surprised", intensity: 0.7, halfLifeSec: 1.0 },
      };

    case "drag_land":
      return {
        delta: { p: 0.08, a: -0.15, d: 0.1 },
        salience: 0.15,
        rule: "drag_landed",
        summary: "平稳落回桌面",
      };

    case "praise":
      return {
        delta: { p: 0.38, a: 0.28, d: -0.12 },
        salience: 0.55,
        rule: "praise_shy_joy",
        summary: "受到夸奖，开心又有点不好意思",
        pulse: { prototype: "shy", intensity: 0.65, halfLifeSec: 2.2 },
      };

    case "ignored_proactive":
      return {
        delta: { p: -0.15, a: -0.12, d: -0.15 },
        salience: 0.4,
        rule: "proactive_ignored",
        summary: "主动搭话未得到回应，略微收敛",
      };

    case "user_returned":
      return {
        delta: { p: 0.22 + close * 0.15, a: 0.2, d: 0.08 },
        salience: 0.4,
        rule: "welcome_return",
        summary: "注意到用户回来了",
        pulse: { prototype: "joy", intensity: 0.55, halfLifeSec: 1.8 },
      };

    case "interrupted_project":
      return {
        delta: { p: -0.16, a: 0.18, d: -0.05 },
        salience: 0.35,
        rule: "project_interrupted",
        summary: "正在做的事情被打断",
        pulse: { prototype: "annoyed", intensity: 0.5, halfLifeSec: 1.8 },
      };

    case "startle":
      return {
        delta: { p: -0.22, a: 0.65, d: -0.45 },
        salience: 0.45,
        rule: "startle_reflex",
        summary: "受到突发惊吓",
        pulse: { prototype: "afraid", intensity: 0.85, halfLifeSec: 1.2 },
      };

    case "user_replied":
      return {
        delta: { p: 0.18, a: 0.12, d: 0.08 },
        salience: 0.35,
        rule: "user_replied",
        summary: "得到用户回应，心情变好",
      };
  }
}
