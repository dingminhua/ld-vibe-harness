import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { createExperienceArming } from "../lib/experience-arming.js";
import { withTemp } from "./helpers.mjs";

const dshHome = (home) => (...segments) => join(home, ...segments);

test("授权账跨实例复原：重建后同一分身仍可复用绑定，别的仍不可", async () => {
  await withTemp("arm.", async (base) => {
    const home = dshHome(join(base, "home"));
    const first = createExperienceArming({ dshHomePath: home });
    await first.arm({ parentSessionId: "parent-1", projectPath: "/repo", purpose: "x" });
    first.bindForChild({ parentSessionId: "parent-1", childSessionId: "child-R", projectPath: "/repo" });
    const ledgerFile = first.ledgerPath();
    const { readFile } = await import("node:fs/promises");
    let landed = false;
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await readFile(ledgerFile, "utf8")).includes("child-R")) { landed = true; break; }
      } catch {   }
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(landed, true, `绑定未落盘（授权账 ${ledgerFile} 中找不到 child-R）`);

    const second = createExperienceArming({ dshHomePath: home });
    await second.load();
    assert.equal(second.verifyWrite({ childSessionId: "child-R", projectPath: "/repo" }).ok, true,
      "插件热重建后，已绑定的分身不得被静默剥夺能力");
    assert.equal(second.verifyWrite({ childSessionId: "child-OTHER", projectPath: "/repo" }).ok, false);
  });
});

test("ttl 上限被夹住：传入超过 1 小时按 1 小时计", async () => {
  await withTemp("arm.", async (base) => {
    const arming = createExperienceArming({ dshHomePath: dshHome(join(base, "home")) });
    const r = await arming.arm({ parentSessionId: "p", projectPath: "/repo", purpose: "x", ttlMs: 10 * 60 * 60 * 1000 });
    assert.equal(r.ok, true);
    const life = new Date(r.value.arming.expires_at).getTime() - new Date(r.value.arming.armed_at).getTime();
    assert.equal(life, 60 * 60 * 1000, "授权不得成为永久资产");
  });
});

test("无用途的授权被拒：事后读不懂的授权等于不可核验", async () => {
  await withTemp("arm.", async (base) => {
    const arming = createExperienceArming({ dshHomePath: dshHome(join(base, "home")) });
    assert.equal((await arming.arm({ parentSessionId: "p", projectPath: "/repo", purpose: "  " })).ok, false);
    assert.equal((await arming.arm({ parentSessionId: "p", purpose: "x" })).ok, false, "缺项目路径同样拒");
  });
});


test("授权账以 0600 落盘：含会话标识与项目路径，世界可读即泄漏", async () => {
  await withTemp("arm.", async (base) => {
    const home = join(base, "home");
    const arming = createExperienceArming({ dshHomePath: dshHome(home) });
    await arming.arm({ parentSessionId: "p1", projectPath: "/repo", purpose: "x" });
    const { stat, readFile } = await import("node:fs/promises");
    if (process.platform !== "win32") {
      const fileMode = (await stat(arming.ledgerPath())).mode & 0o777;
      assert.equal(fileMode, 0o600, `授权账权限为 ${fileMode.toString(8)}，宽于 0600 即泄漏会话标识`);
      const dirMode = (await stat(join(home, "ldvh"))).mode & 0o777;
      assert.equal(dirMode, 0o700, `载体目录权限为 ${dirMode.toString(8)}，管辖载体同层取 0700`);
    }
    assert.ok((await readFile(arming.ledgerPath(), "utf8")).includes("p1"));
  });
});

test("既有 0644 载体在下次写入时被收紧为 0600（存量不靠人工补救）", async (t) => {
  if (process.platform === "win32") {
    t.skip("Windows 无 POSIX mode，无法构造 0644 前置条件；0600 收紧按红线4 登记为未覆盖");
    return;
  }
  await withTemp("arm.", async (base) => {
    const home = join(base, "home");
    const { mkdir, writeFile, chmod, stat } = await import("node:fs/promises");
    const dir = join(home, "ldvh");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "experience-arming.json"), JSON.stringify({ version: 1, entries: [] }), { mode: 0o644 });
    await chmod(join(dir, "experience-arming.json"), 0o644);
    assert.equal((await stat(join(dir, "experience-arming.json"))).mode & 0o777, 0o644, "前置条件：造出宽权限存量");

    const arming = createExperienceArming({ dshHomePath: dshHome(home) });
    await arming.load();
    await arming.arm({ parentSessionId: "p2", projectPath: "/repo", purpose: "x" });
    const mode = (await stat(arming.ledgerPath())).mode & 0o777;
    assert.equal(mode, 0o600, `原子替换后权限未收紧（实际 ${mode.toString(8)}）——存量宽权限会一直留在那`);
  });
});

test("两个实例并发写账：不得丢条目（锁与串行链各管一层竞态）", async () => {
  await withTemp("arm.", async (base) => {
    const home = join(base, "home");
    const a = createExperienceArming({ dshHomePath: dshHome(home) });
    const b = createExperienceArming({ dshHomePath: dshHome(home) });
    await a.load(); await b.load();
    await Promise.all([
      a.arm({ parentSessionId: "p-a", projectPath: "/repo", purpose: "A" }),
      b.arm({ parentSessionId: "p-b", projectPath: "/repo", purpose: "B" })
    ]);
    const reloaded = createExperienceArming({ dshHomePath: dshHome(home) });
    await reloaded.load();
    const ids = reloaded.list().map((e) => e.parent_session_id).sort();
    assert.deepEqual(ids, ["p-a", "p-b"], "两条授权都必须留在账上");
  });
});

test("load({ reload: true }) 刷新常驻实例缓存，且 flush() 确保 bindForChild 落盘后再校验", async () => {
  await withTemp("arm-reload.", async (base) => {
    const home = join(base, "home");
    const daemonArming = createExperienceArming({ dshHomePath: dshHome(home) });
    await daemonArming.load();
    assert.equal(daemonArming.verifyWrite({ childSessionId: "c-reload", projectPath: "/repo" }).ok, false);

    const mcpArming = createExperienceArming({ dshHomePath: dshHome(home) });
    await mcpArming.arm({ parentSessionId: "p-reload", projectPath: "/repo", purpose: "跨进程同步" });

    // 未传 reload 时常驻实例仍保留旧缓存；传 reload: true 后立即可绑定并 flush 落盘
    assert.equal(daemonArming.bindForChild({ parentSessionId: "p-reload", childSessionId: "c-reload", projectPath: "/repo" }).ok, false);
    await daemonArming.load({ reload: true });
    const bound = daemonArming.bindForChild({ parentSessionId: "p-reload", childSessionId: "c-reload", projectPath: "/repo" });
    assert.equal(bound.ok, true);
    await daemonArming.flush();

    const thirdInstance = createExperienceArming({ dshHomePath: dshHome(home) });
    await thirdInstance.load();
    const verified = thirdInstance.verifyWrite({ childSessionId: "c-reload", projectPath: "/repo" });
    assert.equal(verified.ok, true, "flush 后第三实例必须立即验签通过");
  });
});
