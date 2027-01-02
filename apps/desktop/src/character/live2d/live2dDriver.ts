/**
 * live2dDriver —— PixiJS 7 + Cubism 4/5 实时驱动器（L0 Live2D 混合态 PoC）。
 *
 * 关键工程细节：
 * - 接管 `internalModel.physics` 的执行顺序：先由 S1/S2/S3 写入眼/头/身/眉/口/脸红/呼吸参数，
 *   再运行 Live2D 原生 `.physics3.json` 摆锤物理，让每次歪头、摸头蹭动、连戳弹开和拖拽都真实带动发丝、丝带与衣物。
 * - 自动探测当前模型实际存在的参数 ID，同时无缝兼容 Hiyori（Cubism 4）与 Mao（Cubism 5）及第三方模型。
 * - 支持 `ambient`（角落轻驻半身）与 `companion`（互动特写）两态丝滑镜头缩放过渡。
 */
import * as PIXI from "pixi.js";
import type { Live2DModel as Live2DModelType } from "pixi-live2d-display-lipsyncpatch/cubism4";
import type { TouchZone } from "../reflexRules";
import {
  classifyLive2DHitZone,
  probeLive2DCapabilities,
  type Live2DModelCapabilities,
} from "./live2dCapabilities";
import {
  computeLive2DTransform,
  type HybridViewMode,
  type Live2DParamValues,
} from "./live2dParamMapper";

export type Live2DSampleId = "Hiyori" | "Mao";

export const LIVE2D_SAMPLE_URLS: Record<Live2DSampleId, string> = {
  Hiyori: "/live2d/Hiyori/Hiyori.model3.json",
  Mao: "/live2d/Mao/Mao.model3.json",
};

const CUBISM_CORE_URL = "/live2d/live2dcubismcore.min.js";
let cubismCorePromise: Promise<void> | null = null;
let live2dPluginPromise: Promise<typeof import("pixi-live2d-display-lipsyncpatch/cubism4")> | null =
  null;

function ensureCubismCoreLoaded(): Promise<void> {
  if (
    typeof (window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore !== "undefined"
  ) {
    return Promise.resolve();
  }
  if (!cubismCorePromise) {
    cubismCorePromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = CUBISM_CORE_URL;
      script.async = true;
      script.onload = () => {
        if (
          typeof (window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore ===
          "undefined"
        ) {
          cubismCorePromise = null;
          reject(new Error("live2dcubismcore.min.js 加载后未注册 Live2DCubismCore"));
          return;
        }
        resolve();
      };
      script.onerror = () => {
        cubismCorePromise = null;
        script.remove();
        reject(
          new Error("无法加载 /live2d/live2dcubismcore.min.js（请先运行 pnpm assets:live2d）"),
        );
      };
      document.head.appendChild(script);
    });
  }
  return cubismCorePromise;
}

async function loadLive2DModelClass(): Promise<typeof Live2DModelType> {
  await ensureCubismCoreLoaded();
  if (!live2dPluginPromise) {
    live2dPluginPromise = import("pixi-live2d-display-lipsyncpatch/cubism4").then((mod) => {
      mod.Live2DModel.registerTicker(PIXI.Ticker);
      return mod;
    });
  }
  const mod = await live2dPluginPromise;
  return mod.Live2DModel;
}

interface CubismCoreModelLike {
  getParameterIndex(id: string): number;
  setParameterValueById(id: string, value: number, weight?: number): void;
}

interface CubismPhysicsLike {
  evaluate(coreModel: unknown, dtSec: number): void;
}

interface InternalModelLike {
  coreModel: CubismCoreModelLike;
  physics?: CubismPhysicsLike;
  originalWidth: number;
  originalHeight: number;
  eyeBlink?: unknown;
  hitAreas?: Record<string, unknown>;
  motionManager?: {
    definitions?: Record<string, unknown>;
    expressionManager?: {
      definitions?: Array<{ Name?: string; name?: string }>;
    };
  };
  on(event: string, fn: () => void): void;
  off?(event: string, fn: () => void): void;
}

export class Live2DDriver {
  private readonly app: PIXI.Application;
  private model: Live2DModelType | null = null;
  private capabilities: Live2DModelCapabilities | null = null;
  private physicsRef: CubismPhysicsLike | null = null;
  private pendingParams: Live2DParamValues | null = null;
  private lastDtSec = 1 / 60;
  private hybridMode: HybridViewMode = "ambient";
  private curScale = 0;
  private curX = 0;
  private curY = 0;
  private disposed = false;
  private detachBeforeModelUpdate: (() => void) | null = null;

  constructor(container: HTMLElement) {
    const width = Math.max(1, container.clientWidth || 320);
    const height = Math.max(1, container.clientHeight || 400);
    this.app = new PIXI.Application({
      width,
      height,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoStart: false,
      powerPreference: "low-power",
    });
    const view = this.app.view as HTMLCanvasElement;
    view.style.display = "block";
    container.appendChild(view);
  }

  get canvas(): HTMLCanvasElement {
    return this.app.view as HTMLCanvasElement;
  }

  get modelCapabilities(): Live2DModelCapabilities | null {
    return this.capabilities;
  }

  async loadModel(modelUrl: string): Promise<{
    width: number;
    height: number;
    capabilities: Live2DModelCapabilities;
  }> {
    if (this.disposed) throw new Error("Live2DDriver already disposed");
    const Live2DModel = await loadLive2DModelClass();
    if (this.disposed) throw new Error("Live2DDriver disposed during runtime load");

    if (this.model) {
      this.detachBeforeModelUpdate?.();
      this.detachBeforeModelUpdate = null;
      this.app.stage.removeChild(this.model as unknown as PIXI.DisplayObject);
      this.model.destroy({ texture: true, baseTexture: true });
      this.model = null;
      this.physicsRef = null;
      this.capabilities = null;
    }

    const model = await Live2DModel.from(modelUrl, {
      autoInteract: false,
      autoUpdate: false,
    });
    if (this.disposed) {
      model.destroy({ texture: true, baseTexture: true });
      throw new Error("Live2DDriver disposed during model load");
    }

    const internal = model.internalModel as unknown as InternalModelLike;
    // 禁用自带随机眨眼（改由 S1 BlinkController 精确控制），并接管 physics 执行顺序
    internal.eyeBlink = undefined;
    if (internal.physics) {
      this.physicsRef = internal.physics;
      internal.physics = undefined;
    }

    const exprDefs = internal.motionManager?.expressionManager?.definitions ?? [];
    const expressionNames = exprDefs
      .map((d) => d?.Name ?? d?.name ?? "")
      .filter((n): n is string => Boolean(n));
    const motionGroups = Object.keys(internal.motionManager?.definitions ?? {});
    const hitAreaNames = Object.keys(internal.hitAreas ?? {});

    const caps = probeLive2DCapabilities(internal.coreModel, {
      expressionNames,
      motionGroups,
      hitAreaNames,
    });
    this.capabilities = caps;

    const paramEntries = Object.entries(caps.paramMap) as Array<[keyof Live2DParamValues, string]>;

    const onBeforeModelUpdate = () => {
      if (!this.pendingParams) return;
      const core = internal.coreModel;
      for (const [canonicalKey, actualId] of paramEntries) {
        const val = this.pendingParams[canonicalKey];
        if (Number.isFinite(val)) {
          core.setParameterValueById(actualId, val, 1);
        }
      }
      // 关键：在所有生命参数写完之后再跑原生发丝/衣物物理求解
      this.physicsRef?.evaluate(core, this.lastDtSec);
    };
    this.detachBeforeModelUpdate?.();
    this.detachBeforeModelUpdate = () => internal.off?.("beforeModelUpdate", onBeforeModelUpdate);
    internal.on("beforeModelUpdate", onBeforeModelUpdate);

    model.anchor.set(0.5, 0.5);
    this.model = model;
    this.app.stage.addChild(model as unknown as PIXI.DisplayObject);
    this.curScale = 0; // 首次强制贴合目标镜头
    this.syncLayout(1);
    return {
      width: internal.originalWidth || 1000,
      height: internal.originalHeight || 1200,
      capabilities: caps,
    };
  }

  setHybridMode(mode: HybridViewMode): void {
    this.hybridMode = mode;
  }

  /** 触发模型内置动作组（如 TapBody / Idle），用于丰富肢体变化。 */
  playMotionGroup(group: string): void {
    if (!this.model) return;
    if (this.capabilities && !this.capabilities.motionGroups.includes(group)) {
      return;
    }
    void this.model.motion(group).catch((err) => {
      console.warn(`[mochi] Live2D 动作组播放失败：${group}`, err);
    });
  }

  resize(width: number, height: number): void {
    if (this.disposed) return;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    this.app.renderer.resize(w, h);
    this.syncLayout(1);
  }

  /** 推进单帧并渲染。 */
  renderFrame(dtMs: number, params: Live2DParamValues): void {
    if (this.disposed || !this.model) return;
    const clampedMs = Math.min(100, Math.max(1, dtMs));
    this.lastDtSec = clampedMs / 1000;
    this.pendingParams = params;
    this.syncLayout(1 - Math.exp(-this.lastDtSec / 0.2));
    this.model.update(clampedMs);
    this.app.render();
  }

  /**
   * 角色命中与分区判定（兼容全系列 Live2D 模型）：
   * 先以当前渲染包围盒过滤空白穿透区，再按垂直解剖比例分出 Head / Face / Body，
   * 使轻抚头顶、戳脸与点击身体交互天然符合直觉。
   */
  hitTestAt(clientX: number, clientY: number): TouchZone | null {
    if (!this.model || this.disposed) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    if (localX < 0 || localY < 0 || localX > rect.width || localY > rect.height) {
      return null;
    }

    const scaleX = this.app.screen.width / rect.width;
    const scaleY = this.app.screen.height / rect.height;
    const stageX = localX * scaleX;
    const stageY = localY * scaleY;

    // 优先使用模型的真实几何包围盒并收缩左右透明羽化边缘
    const bounds = this.model.getBounds();
    const padX = bounds.width * 0.18;
    const left = bounds.x + padX;
    const right = bounds.x + bounds.width - padX;
    const top = Math.max(0, bounds.y + bounds.height * 0.03);
    const bottom = Math.min(this.app.screen.height, bounds.y + bounds.height);
    if (stageX < left || stageX > right || stageY < top || stageY > bottom) {
      return null;
    }

    // 先尝试模型原生 HitArea 命中，再结合可见轮廓比例做头/脸/身归类
    let hitAreas: string[] = [];
    try {
      hitAreas = this.model.hitTest(stageX, stageY) ?? [];
    } catch {
      hitAreas = [];
    }
    const visibleH = Math.max(1, Math.min(this.app.screen.height, bottom) - top);
    const relY = (stageY - top) / visibleH;
    return classifyLive2DHitZone(hitAreas, relY, this.hybridMode);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachBeforeModelUpdate?.();
    this.detachBeforeModelUpdate = null;
    if (this.model) {
      this.app.stage.removeChild(this.model as unknown as PIXI.DisplayObject);
      this.model.destroy({ texture: true, baseTexture: true });
      this.model = null;
    }
    this.physicsRef = null;
    this.capabilities = null;
    const view = this.app.view as HTMLCanvasElement;
    this.app.destroy(true, { children: true, texture: true, baseTexture: true });
    if (view.parentElement) view.parentElement.removeChild(view);
  }

  private syncLayout(alpha: number): void {
    if (!this.model) return;
    const internal = this.model.internalModel as unknown as InternalModelLike;
    const stageW = this.app.screen.width;
    const stageH = this.app.screen.height;
    const target = computeLive2DTransform(
      stageW,
      stageH,
      internal.originalWidth || 1000,
      internal.originalHeight || 1200,
      this.hybridMode,
    );
    if (this.curScale <= 0 || alpha >= 0.99) {
      this.curScale = target.scale;
      this.curX = target.x;
      this.curY = target.y;
    } else {
      this.curScale += (target.scale - this.curScale) * alpha;
      this.curX += (target.x - this.curX) * alpha;
      this.curY += (target.y - this.curY) * alpha;
    }
    this.model.scale.set(this.curScale);
    this.model.position.set(this.curX, this.curY);
  }
}
