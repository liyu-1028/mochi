import type { VRMHumanBoneName } from "@pixiv/three-vrm";

export type PoseRole = "enter" | "loop" | "exit" | "interrupt" | "oneshot";

export type EulerDeg = readonly [number, number, number];
export type Vec3 = readonly [number, number, number];

export interface KeyPoseDef {
  id: string;
  behaviorId: number;
  behavior: string;
  role: PoseRole;
  variant: string;
  intent: string;
  readableAs: string;
  /** 相对站立髋高 H 的归一化位移（[x, y, z]） */
  hipsOffset: Vec3;
  /** VRM humanoid 归一化空间相对 T-pose 局部欧拉角（XYZ 顺序，度） */
  bones: Partial<Record<VRMHumanBoneName, EulerDeg>>;
  /** 可选：依赖的挂点道具标识（对应 PropAnchor） */
  prop?: string;
  /** 建议停留时长（秒） */
  holdSeconds: number;
  source: string;
}

export interface PoseValidationIssue {
  poseId: string;
  severity: "error" | "warning";
  message: string;
}
