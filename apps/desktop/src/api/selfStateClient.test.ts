import { describe, expect, it } from "vitest";
import {
  createDefaultSelfState,
  createMemorySelfStateClient,
  SELF_STATE_SCHEMA_VERSION,
} from "./selfStateClient";

describe("selfStateClient (memory fallback)", () => {
  it("loads default state, saves updates, and isolates mutations", async () => {
    let clock = 1_767_000_000_000;
    const client = createMemorySelfStateClient(() => clock);

    const loaded = await client.load();
    expect(loaded.state.version).toBe(SELF_STATE_SCHEMA_VERSION);
    expect(loaded.recoveredFromSnapshot).toBe(false);
    expect(loaded.state.personality.sliders.curiosity).toBe(60);

    loaded.state.needs.energy = 35;
    loaded.state.projects.push({
      id: "read_book",
      name: "看书",
      progress: 5,
      interest: 0.9,
      updatedAtMs: clock,
      status: "active",
      completedCount: 0,
    });
    clock += 5000;
    const saved = await client.save(loaded.state);
    expect(saved.updatedAtMs).toBe(1_767_000_005_000);

    // 外部篡改返回值不影响内部快照
    saved.needs.energy = 99;
    const reloaded = await client.load();
    expect(reloaded.state.needs.energy).toBe(35);
    expect(reloaded.state.projects).toHaveLength(1);
  });

  it("appends events, filters by kind in reverse order, exports, clears memories, and resets", async () => {
    const client = createMemorySelfStateClient(() => 1_767_000_000_000);
    await client.appendEvent({
      id: "e1",
      tsMs: 1000,
      kind: "episode",
      source: "touch",
      summary: "轻抚头顶",
    });
    await client.appendEvent({
      id: "e2",
      tsMs: 2000,
      kind: "trace",
      source: "utility",
      summary: "切换到看书",
    });

    const all = await client.recentEvents(10);
    expect(all.map((e) => e.id)).toEqual(["e2", "e1"]);

    const episodes = await client.recentEvents(10, "episode");
    expect(episodes.map((e) => e.id)).toEqual(["e1"]);

    const exported = JSON.parse(await client.exportJson()) as {
      schemaVersion: number;
      recentEvents: Array<{ id: string }>;
    };
    expect(exported.schemaVersion).toBe(SELF_STATE_SCHEMA_VERSION);
    expect(exported.recentEvents.map((e) => e.id)).toEqual(["e2", "e1"]);

    const state = createDefaultSelfState(1000);
    state.personality.sliders.liveliness = 80;
    state.selfNarrative.summary = "今天看了一会儿书";
    await client.save(state);

    const cleared = await client.clearMemories();
    expect(cleared.personality.sliders.liveliness).toBe(80);
    expect(cleared.selfNarrative.summary).toBe("");
    expect(await client.recentEvents(10)).toEqual([]);

    const reset = await client.reset();
    expect(reset.personality.sliders.liveliness).toBe(50);
  });
});
