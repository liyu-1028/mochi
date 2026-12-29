/**
 * visualEmotes —— 脸颊 blush 与克制轻量神态微符号补偿层（S2-2，设计 §4.7）。
 *
 * 补齐 VRM 标准与 VRoid 模型普遍缺失的 Cheek（脸红/害羞）通道，并在极克制前提下
 * 提供可一键关闭的头顶微符号（Zzz、?、!、💢、汗滴），服务于"一眼看得懂"。
 * 零外部贴图依赖，在无 Canvas 的 Node/Vitest 环境自动降级为纯色材质不报错。
 */
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { VisualEmoteSymbol } from "./expressionPrototypes";

function makeBlushTexture(): THREE.Texture | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, "rgba(255, 118, 138, 0.72)");
  grad.addColorStop(0.55, "rgba(255, 136, 152, 0.32)");
  grad.addColorStop(1, "rgba(255, 136, 152, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function makeSymbolTexture(symbol: Exclude<VisualEmoteSymbol, "none">): THREE.Texture | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, 96, 96);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 52px system-ui, sans-serif";
  const glyphs: Record<Exclude<VisualEmoteSymbol, "none">, { text: string; color: string }> = {
    zzz: { text: "Zzz", color: "#6c8ebf" },
    question: { text: "?", color: "#f2a65a" },
    exclaim: { text: "!", color: "#f06c6c" },
    anger: { text: "💢", color: "#e85d5d" },
    sweat: { text: "💧", color: "#68b0e8" },
  };
  const g = glyphs[symbol];
  ctx.fillStyle = g.color;
  ctx.fillText(g.text, 48, 52);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class VisualEmoteOverlay {
  private readonly group = new THREE.Group();
  private readonly blushLeft: THREE.Mesh;
  private readonly blushRight: THREE.Mesh;
  private readonly blushMat: THREE.MeshBasicMaterial;
  private readonly symbolSprite: THREE.Sprite;
  private readonly symbolMat: THREE.SpriteMaterial;
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpOffset = new THREE.Vector3();

  private enabled = true;
  private activeSymbol: VisualEmoteSymbol = "none";
  private symbolAlpha = 0;
  private elapsed = 0;

  constructor(
    private readonly vrm: VRM,
    private readonly scene: THREE.Scene,
  ) {
    this.group.name = "mochi-visual-emotes";

    const blushTex = makeBlushTexture();
    if (blushTex) this.textures.set("blush", blushTex);
    this.blushMat = new THREE.MeshBasicMaterial({
      color: 0xff8095,
      map: blushTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const cheekGeo = new THREE.PlaneGeometry(0.055, 0.032);
    this.blushLeft = new THREE.Mesh(cheekGeo, this.blushMat);
    this.blushRight = new THREE.Mesh(cheekGeo, this.blushMat);
    this.blushLeft.visible = false;
    this.blushRight.visible = false;

    this.symbolMat = new THREE.SpriteMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.symbolSprite = new THREE.Sprite(this.symbolMat);
    this.symbolSprite.scale.set(0.11, 0.11, 1);
    this.symbolSprite.visible = false;

    this.group.add(this.blushLeft, this.blushRight, this.symbolSprite);
    this.scene.add(this.group);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.blushLeft.visible = false;
      this.blushRight.visible = false;
      this.symbolSprite.visible = false;
      this.symbolAlpha = 0;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  get currentBlushOpacity(): number {
    return this.blushMat.opacity;
  }

  get currentSymbol(): VisualEmoteSymbol {
    return this.activeSymbol;
  }

  step(dt: number, blush: number, symbol: VisualEmoteSymbol): void {
    if (!this.enabled) return;
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    this.elapsed += safeDt;

    const head = this.vrm.humanoid.getNormalizedBoneNode("head");
    if (!head) return;
    head.getWorldPosition(this.tmpPos);
    head.getWorldQuaternion(this.tmpQuat);

    // 1. 脸颊 blush（位于默认头骨上方 ~0.075、前方 ~0.088、左右 ±0.058）
    const opacity = THREE.MathUtils.clamp(blush * 0.75, 0, 0.75);
    this.blushMat.opacity = opacity;
    const showBlush = opacity > 0.02;
    this.blushLeft.visible = showBlush;
    this.blushRight.visible = showBlush;
    if (showBlush) {
      this.tmpOffset.set(0.056, 0.072, 0.09).applyQuaternion(this.tmpQuat);
      this.blushLeft.position.copy(this.tmpPos).add(this.tmpOffset);
      this.blushLeft.quaternion.copy(this.tmpQuat);

      this.tmpOffset.set(-0.056, 0.072, 0.09).applyQuaternion(this.tmpQuat);
      this.blushRight.position.copy(this.tmpPos).add(this.tmpOffset);
      this.blushRight.quaternion.copy(this.tmpQuat);
    }

    // 2. 头顶右上方克制微符号
    if (symbol !== this.activeSymbol) {
      this.activeSymbol = symbol;
      if (symbol !== "none") {
        let tex = this.textures.get(symbol) ?? null;
        if (!tex) {
          tex = makeSymbolTexture(symbol);
          if (tex) this.textures.set(symbol, tex);
        }
        this.symbolMat.map = tex;
        this.symbolMat.needsUpdate = true;
      }
    }
    const targetAlpha = symbol !== "none" ? 0.88 : 0;
    this.symbolAlpha += (targetAlpha - this.symbolAlpha) * (1 - Math.exp(-safeDt * 8));
    this.symbolMat.opacity = this.symbolAlpha;
    this.symbolSprite.visible = this.symbolAlpha > 0.02;
    if (this.symbolSprite.visible) {
      const bob = Math.sin(this.elapsed * 3.2) * 0.012;
      this.tmpOffset.set(0.15, 0.24 + bob, 0.02).applyQuaternion(this.tmpQuat);
      this.symbolSprite.position.copy(this.tmpPos).add(this.tmpOffset);
    }
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.blushLeft.geometry.dispose();
    this.blushMat.dispose();
    this.symbolMat.dispose();
    for (const tex of this.textures.values()) tex.dispose();
    this.textures.clear();
  }
}
