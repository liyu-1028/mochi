import { loadVrmStage } from "../character/vrm/driver";
import { DOCK_HEIGHT, PAD, GAP } from "../layout/characterLayout";

export async function captureProbe(save: (label: string, image: Blob) => Promise<void>) {
  const host = document.createElement("div");
  host.style.cssText = `position:absolute;inset:${PAD}px ${PAD}px ${PAD + GAP + DOCK_HEIGHT}px;`;
  document.body.appendChild(host);
  let pending: ((canvas: HTMLCanvasElement) => void) | undefined;
  let count = 0;
  const stage = await loadVrmStage(host, "/skins/mochi-vrm/model.vrm", {
    view: "desktop",
    onFrame(canvas) {
      count++;
      const callback = pending;
      pending = undefined;
      callback?.(canvas);
    },
  });
  const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const capture = async (label: string) => {
    const image = await new Promise<HTMLCanvasElement>((resolve) => {
      pending = (canvas) => {
        const snapshot = document.createElement("canvas");
        snapshot.width = canvas.width;
        snapshot.height = canvas.height;
        snapshot.getContext("2d")!.drawImage(canvas, 0, 0);
        resolve(snapshot);
      };
    });
    const pixels = image.getContext("2d")!.getImageData(0, 0, image.width, image.height).data;
    let drawn = 0;
    let lastRow = -1;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 100) {
        drawn++;
        lastRow = Math.floor(index / (4 * image.width));
      }
    }
    const coverage = drawn / (image.width * image.height);
    if (coverage < 0.01 || coverage > 0.95)
      throw new Error("Unexpected canvas coverage: " + coverage);
    const blob = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG encoding failed");
    await save(label, blob);
    return {
      coverage,
      bottomGap: ((image.height - lastRow - 1) * host.clientHeight) / image.height,
    };
  };

  try {
    stage.driver.applyState("idle", null);
    stage.driver.setNaturalIdle(true);
    stage.driver.setFps(30);
    await wait(800);
    count = 0;
    const start = performance.now();
    await wait(2000);
    const fps = Math.round((count * 10000) / (performance.now() - start)) / 10;
    const idle = await capture("idle");
    const accepted = stage.driver.playPose({
      durationMs: 1600,
      pitch: 4,
      yaw: 0,
      tilt: 14,
      lean: 4,
      leftArm: 0,
      rightArm: 35,
    });
    if (!accepted) throw new Error("Pose was rejected");
    await wait(750);
    const pose = await capture("pose");
    stage.driver.stopAction();
    stage.driver.setDozing(true);
    stage.driver.setPosture({ headZ: -12 });
    await wait(1400);
    const nap = await capture("nap");
    const context = host.querySelector("canvas")?.getContext("webgl2");
    const extension = context?.getExtension("WEBGL_debug_renderer_info");
    const renderer = extension ? context?.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null;
    return { fps, renderer, frames: { idle, pose, nap } };
  } finally {
    stage.dispose();
    host.remove();
  }
}
