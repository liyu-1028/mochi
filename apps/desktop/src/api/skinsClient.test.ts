/**
 * skinsClient 测试：请求构造（mock fetch，仓库惯例）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSkinModelUrl, skinsApi } from "./skinsClient";

function mockFetch(body: unknown, status = 200) {
  const fn = vi.fn().mockResolvedValue({
    ok: status < 400,
    status,
    statusText: `HTTP ${status}`,
    json: async () => body,
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("skinsApi", () => {
  it("listSkins GET /skins", async () => {
    const fetchMock = mockFetch([{ id: "vrm-test", source: "user", resourceType: "vrm" }]);
    const list = await skinsApi.listSkins();
    expect(list).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:8199/skins");
  });

  it("importSkin 走 FormData 且不设 Content-Type", async () => {
    const fetchMock = mockFetch({ id: "vrm-test", source: "user" }, 201);
    const file = new File([new Uint8Array([1, 2, 3])], "character.vrm", {
      type: "application/octet-stream",
    });
    const result = await skinsApi.importSkin(file);
    expect(result.id).toBe("vrm-test");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8199/skins/import");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.headers).toBeUndefined(); // 浏览器自动定 multipart boundary
    expect((init.body as FormData).get("file")).toBe(file);
  });

  it("deleteSkin DELETE 带编码", async () => {
    mockFetch(undefined, 204);
    await expect(skinsApi.deleteSkin("a b")).resolves.toBeUndefined();
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("http://127.0.0.1:8199/skins/a%20b");
  });

  it("错误响应抛出服务端 detail", async () => {
    mockFetch({ detail: "皮肤 ID 已存在：dup" }, 409);
    const file = new File([new Uint8Array([1])], "x.zip");
    await expect(skinsApi.importSkin(file)).rejects.toThrow("皮肤 ID 已存在：dup");
  });

  it("204 返回 undefined（deleteSkin）", async () => {
    const fetchMock = mockFetch(undefined, 204);
    await expect(skinsApi.deleteSkin("x")).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:8199/skins/x");
  });

  it("resolveSkinModelUrl 正确拼接 Live2D 入口 URL", () => {
    expect(
      resolveSkinModelUrl({
        resourceBaseUrl: "/live2d/Hiyori/",
        modelFile: "Hiyori.model3.json",
      }),
    ).toBe("/live2d/Hiyori/Hiyori.model3.json");
    expect(
      resolveSkinModelUrl({
        resourceBaseUrl: "http://127.0.0.1:8199/user-skins/my-l2d",
        modelFile: "MyChar.model3.json",
      }),
    ).toBe("http://127.0.0.1:8199/user-skins/my-l2d/MyChar.model3.json");
    expect(
      resolveSkinModelUrl({
        resourceBaseUrl: "/live2d/default",
      }),
    ).toBe("/live2d/default/model.model3.json");
  });
});
