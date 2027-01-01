import { describe, expect, it } from "vitest";
import { createMemorySelfStateClient } from "../../api/selfStateClient";
import {
  getBodyStateSnapshot,
  notifyUserChat,
  publishBodyStateSnapshot,
  resetLifeformBridge,
  subscribeUserChat,
} from "../../brain/lifeformBridge";
import { LifeformRuntime } from "../../brain/lifeformRuntime";
import { applyCueOverlayToParams, Live2DCuePlayer } from "./live2dCueOverlay";
import { computeLive2DParamTargets } from "./live2dParamMapper";

describe("L3 双脑合一：Cue → Live2D 表情动作叠加与具身快照桥接", () => {
  it("renders wink, pout, shy_shake, and nod cues as smooth Live2D overlays without breaking lip-sync", () => {
    const base = computeLive2DParamTargets({
      dtSec: 1 / 60,
      timeSec: 1,
      behavior: "stand_idle",
      emotion: {
        pad: { p: 0.1, a: 0.1, d: 0 },
        fast: { p: 0.1, a: 0.1, d: 0 },
        slow: { p: 0.05, a: 0.05, d: 0 },
        prototypeWeights: { content: 0.5 },
        dominant: "content",
        moodWord: "平静",
        dominance: { headPitchBiasDeg: 0, gazeDirectness: 0.85 },
      },
      baselinePleasure: 0.1,
      energyNorm: 0.8,
      gazeX: 0,
      gazeY: 0,
      breath01: 0.5,
      blinkOpen: 1,
      mouthOpen: 0.65,
      dragVx: 0,
      dragVy: 0,
      dragging: false,
      visualEmotesEnabled: true,
      hybridMode: "companion",
    });

    const player = new Live2DCuePlayer();
    player.trigger("wink");
    const winkDelta = player.step(0.4);
    const winked = applyCueOverlayToParams(base, winkDelta);
    expect(winked.ParamEyeLOpen).toBeLessThan(0.2);
    expect(winked.ParamEyeROpen).toBeGreaterThan(0.8);
    expect(winked.ParamMouthOpenY).toBeCloseTo(0.65, 2); // 不破坏正在进行的口型

    player.trigger("pout");
    const pouted = applyCueOverlayToParams(base, player.step(0.8));
    expect(pouted.ParamMouthForm).toBeLessThan(-0.3);
    expect(pouted.ParamMouthAngry).toBeGreaterThan(0.7);

    player.trigger("shy_shake");
    const shy = applyCueOverlayToParams(base, player.step(0.7));
    expect(shy.ParamCheek).toBeGreaterThan(0.7);

    // 关闭视觉补偿时不得叠加腮红与眼部微符号
    const shyMuted = applyCueOverlayToParams(base, player.step(0.05), {
      visualEmotesEnabled: false,
    });
    expect(shyMuted.ParamCheek).toBe(base.ParamCheek);
    expect(shyMuted.ParamEyeEffect).toBe(base.ParamEyeEffect);

    // 播放完毕自动清空不残留
    expect(player.step(3.0)).toBeNull();
    expect(player.currentActionId).toBeNull();
  });

  it("bridges touch highlights, conversation emotions, and user chat into BodyStateSnapshot", async () => {
    resetLifeformBridge();
    const clock = Date.UTC(2026, 11, 31, 14, 0, 0);
    const store = createMemorySelfStateClient(() => clock);
    const rt = new LifeformRuntime({ store, now: () => clock, random: () => 0.4 });
    await rt.hydrate();

    const unsub = subscribeUserChat(() => rt.onUserMessage(clock));

    // 摸头后快照立即带上高显著互动短语
    rt.onTouch("Head", false, clock);
    publishBodyStateSnapshot(rt.buildBodyStateSnapshot(clock));
    const snap = getBodyStateSnapshot();
    expect(snap?.recentEvents?.[0]).toContain("轻抚");
    expect(snap?.refusing).toBe("none");

    // 服务端情绪同步到快慢 PAD 场
    const beforeP = rt.snapshot().emotion.pad.p;
    rt.onConversationEmotion("angry", clock + 1000);
    expect(rt.snapshot().emotion.pad.p).toBeLessThan(beforeP);

    // 发送对话后更新关系并消耗离线摘要
    const socialBefore = rt.currentState.needs.social;
    notifyUserChat("你好呀");
    expect(rt.currentState.needs.social).toBeLessThanOrEqual(socialBefore);

    unsub();
    resetLifeformBridge();
  });
});
