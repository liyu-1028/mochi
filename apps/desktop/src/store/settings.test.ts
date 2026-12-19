/**
 * settings store 测试：语言 hydrate / 乐观切换 / 失败回滚（fetch mock）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCALE } from "../i18n/strings";
import { defaultAutonomy } from "../brain/activityArea";
import { useSettings } from "./settings";

function mockFetch(impl: (url: string) => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => impl(String(url))),
  );
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  useSettings.setState({ language: DEFAULT_LOCALE, naturalIdle: true, autonomy: defaultAutonomy });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("hydrate", () => {
  it("从 sidecar 同步语言设置", async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ general: { language: "en" } })));
    await useSettings.getState().hydrate();
    expect(useSettings.getState().language).toBe("en");
  });

  it("sidecar 未就绪时保持默认语言", async () => {
    mockFetch(() => Promise.reject(new Error("network down")));
    await useSettings.getState().hydrate();
    expect(useSettings.getState().language).toBe(DEFAULT_LOCALE);
  });

  it("非法语言值不覆盖默认", async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ general: { language: "fr" } })));
    await useSettings.getState().hydrate();
    expect(useSettings.getState().language).toBe(DEFAULT_LOCALE);
  });
});

describe("autonomy permissions", () => {
  it("does not restore old permissions if a revocation arrives during hydration", async () => {
    const old = { ...defaultAutonomy, idle: true, roam: true };
    useSettings.setState({ autonomy: old });
    mockFetch(() => Promise.resolve(jsonResponse({ general: { autonomy: old } })));
    const loading = useSettings.getState().hydrate();
    useSettings.setState({ autonomy: defaultAutonomy });
    await loading;
    expect(useSettings.getState().autonomy).toEqual(defaultAutonomy);
  });

  it("only activates consent after the server confirms the setting", async () => {
    const autonomy = { ...defaultAutonomy, idle: true, roam: true, right: 90 };
    mockFetch(() => Promise.resolve(jsonResponse({})));
    await expect(useSettings.getState().saveAutonomy(autonomy)).rejects.toThrow();
    expect(useSettings.getState().autonomy).toEqual(defaultAutonomy);
    mockFetch(() => Promise.resolve(jsonResponse({ autonomy })));
    await useSettings.getState().saveAutonomy(autonomy);
    expect(useSettings.getState().autonomy).toEqual(autonomy);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/config/general"),
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ autonomy }) }),
    );
  });
});

describe("natural idle", () => {
  it("hydrates the preference and only writes the changed field", async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ general: { naturalIdle: false } })));
    await useSettings.getState().hydrate();
    expect(useSettings.getState().naturalIdle).toBe(false);
    useSettings.getState().setNaturalIdle(true);
    expect(useSettings.getState().naturalIdle).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringContaining("/config/general"),
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ naturalIdle: true }) }),
    );
  });

  it("rolls back if the write fails", async () => {
    mockFetch(() => Promise.reject(new Error("offline")));
    useSettings.getState().setNaturalIdle(false);
    expect(useSettings.getState().naturalIdle).toBe(false);
    await vi.waitFor(() => expect(useSettings.getState().naturalIdle).toBe(true));
  });
});

describe("setLanguage", () => {
  it("乐观更新即时生效并持久化", async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ language: "en" })));
    useSettings.getState().setLanguage("en");
    expect(useSettings.getState().language).toBe("en");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  });

  it("持久化失败时回滚", async () => {
    mockFetch(() => Promise.reject(new Error("boom")));
    useSettings.getState().setLanguage("en");
    expect(useSettings.getState().language).toBe("en");
    await vi.waitFor(() => expect(useSettings.getState().language).toBe(DEFAULT_LOCALE));
  });

  it("相同语言不触发请求", () => {
    mockFetch(() => Promise.resolve(jsonResponse({ language: DEFAULT_LOCALE })));
    useSettings.getState().setLanguage(DEFAULT_LOCALE);
    expect(fetch).not.toHaveBeenCalled();
  });
});
