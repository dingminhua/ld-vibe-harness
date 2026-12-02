import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const source = await readFile(join(REPO_ROOT, "lib", "client.js"), "utf8");

test("模块标识与包名一致，且注册在 DSH 的模块加载表下", () => {
	assert.ok(source.includes('id: "ld-vibe-harness"'), "客户端模块 id 必须等于包名");
	assert.ok(!source.includes("dsh-ldvh"), "迁移后不得残留旧包名");
	assert.ok(source.includes("window.__ModuleLoader__.load"), "须走宿主的懒加载工厂");
	assert.ok(source.includes('var inject = ["slots", "locale"]'), "注入面只含 slots 与 locale");
	assert.ok(!source.includes('"uiConversation"'), "uiConversation 无消费者，不得硬注入");
	assert.ok(!source.includes('"connection"]'), "设置面不得注入未使用的 connection 服务");
});

test("设置页注册在 settings.section，并与导航图标共用同一 id", () => {
	assert.ok(source.includes('slotsCtx.slots.inject("settings.section"'), "配置面只住在设置面板");
	assert.ok(source.includes('name: "settings.section.icon"'), "导航图标须单独注册");
	assert.ok(source.includes('var LDVH_SETTINGS_SECTION_ID = "ldvh";'), "节 id 单一来源");
	const ids = source.match(/id: LDVH_SETTINGS_SECTION_ID/g) ?? [];
	assert.equal(ids.length, 2, "settings.section 与 settings.section.icon 必须共用同一 id");
	assert.ok(source.includes('label: function () { return t("row.title"); }'), "导航行须有可读标签");
	assert.ok(!source.includes('slots.inject("plugins.bundle.config"'), "插件页配置槽位须保持撤除");
	assert.ok(!source.includes('slots.inject("plugins.row.config"'), "插件行配置槽位须保持撤除");
	assert.ok(!source.includes("function LdvhSettingsCard"), "折叠式插件页卡片不得回归");
	assert.ok(source.includes('"row.title": "LDVH"'), "导航标签用短品牌名（长名会被裁切）");
});

test("设置读写走 ~/.ldvh 的 plugin-settings，不落宿主 profile", () => {
	assert.ok(source.includes('callLdvhApi("/plugin-settings")'), "读设置须走共享数据根的端点");
	assert.ok(source.includes('callLdvhApi("/plugin-settings", patch)'), "写设置须走同一端点");
	assert.ok(!source.includes("configForms"), "不得依赖宿主 configForms 服务持久化");
	assert.ok(!source.includes("scope.mutate"), "不得走宿主的 mutate 通道");
	assert.ok(!source.includes("ldvhEntryIdOf"), "命名空间探测随 configForms 一并撤除");
	assert.ok(source.includes("function usePluginSettings"), "设置快照须自持读取与刷新");
	assert.ok(source.includes("settingsApi.refresh()"), "保存成功后须重新拉取权威快照");
});

test("两个挂载开关：先判总开关，再判各自开关", () => {
	assert.ok(source.includes('var sidebarOn = webOn && value && value.showInSidebarTab !== false'));
	assert.ok(source.includes('var conversationOn = webOn && value && value.showInConversationTab !== false'));
	assert.ok(source.includes("applyMountSettings({})"), "未取到设置前须按默认挂载");
	assert.ok(source.includes('if (sidebarOn && mountDisposers.sidebar === null)'), "侧边栏 Tab 仅在开关打开时挂载");
	assert.ok(source.includes('else if (!sidebarOn && mountDisposers.sidebar !== null)'), "侧边栏 Tab 关闭时须卸载");
	assert.ok(source.includes('if (conversationOn && mountDisposers.conversation === null)'), "对话 Tab 仅在开关打开时挂载");
	assert.ok(source.includes('else if (!conversationOn && mountDisposers.conversation !== null)'), "对话 Tab 关闭时须卸载");
	assert.ok(source.includes("pullMountSettings"), "挂载位置须随共享设置变化，而非一次性快照");
	assert.ok(source.includes("ctx.setInterval"), "定时器优先走宿主能力，随插件卸载一并回收");
	assert.ok(source.includes("stopPolling"), "轮询须在插件卸载时可停止");
});

test("两个 Tab 分别注册到 conversation.view 与 betterSidebar，且都软依赖", () => {
	assert.ok(source.includes('name: "conversation.view"'), "对话 Tab 走 conversation.view 槽位");
	assert.ok(source.includes('id: "ldvh"'), "对话 Tab 须有稳定 id");
	assert.ok(source.includes("ctx.inject([\"betterSidebar\"]"), "侧边栏 Tab 须软注入 betterSidebar");
	assert.ok(source.includes('typeof betterSidebar.registerTab !== "function"'), "未装 better-sidebar 时须静默降级");
	assert.ok(source.includes('id: "ldvh:web"'), "侧边栏 Tab 须有稳定 id");
	assert.ok(source.includes("single: true"), "侧边栏 Tab 须单例");
});

test("端口发现：只认 health 的 webPort，失败不缓存", () => {
	assert.ok(source.includes('fetch("/ldvh/api/health"'), "须经宿主前缀取健康态");
	assert.ok(source.includes("body.webPort !== undefined"), "端口来自 health 的 webPort 字段");
	assert.ok(source.includes("function applyWebPort"), "端口须经校验后应用");
	assert.ok(source.includes("function resetPortDiscovery"), "失败态须可重置，不得永久缓存");
	assert.ok(source.includes("if (!ok) portDiscovery = null;"), "探测失败须清空缓存以便重试");
	assert.ok(source.includes('var LDVH_APP_PROTOCOL = "dsh-app:"'), "桌面壳内须走回环源");
});

test("会话跟随：经 /ldvh/state/governance 取管辖项目，拼 ldvhProject", () => {
	assert.ok(source.includes('fetch("/ldvh/state/governance?"'), "须走 state 路由而非 api 路由");
	assert.ok(source.includes('var LDVH_PROJECT_PARAM = "ldvhProject"'), "项目参数名须与 Web 侧同源");
	assert.ok(source.includes("function resolveSessionProject"), "须先按会话、再按 cwd 解析");
	assert.ok(source.includes("function withProjectParam"), "项目参数须合并进既有查询串");
	assert.ok(source.includes("function composeFollowedLocation"), "深链接须在同项目内保留");
});

test("设置面只暴露本仓真实存在的开关，不留空开关", () => {
	for (const gone of [
		"idleCaptureEnabled",
		"frictionDiscoveryEnabled",
		"IDLE_LIMITS",
		"capacityMaintenanceEnabled",
		"memoryHealthEnabled",
	]) {
		assert.ok(!source.includes(gone), `不得残留无实现的开关 ${gone}`);
	}
	for (const key of [
		"showInConversationTab",
		"showInSidebarTab",
		"experienceAccumulationEnabled",
		"reviewAskTimeoutEnabled",
		"reviewAskTimeoutSeconds",
		"injectionBudgetTier",
		"preActionReviewAskEnabled",
		"postWorkReviewAskEnabled",
		"researchConsultAskEnabled",
		"reviewAskSilentRunEnabled",
	]) {
		assert.ok(source.includes(key), `设置面须含 ${key}`);
	}
});

test("文案：摩擦与火花术语已清除，改为意图", () => {
	assert.ok(!source.includes("发现摩擦"), "摩擦业务系统已移除，文案不得残留");
	assert.ok(!source.includes("discover friction"), "英文文案同样不得残留");
	assert.ok(!source.includes("record sparks"), "火花术语已更名为意图");
	assert.ok(source.includes("记录意图"), "中文文案须使用意图");
	assert.ok(source.includes("record intents"), "英文文案须使用 intents");
});

test("鼓励链接指向本仓", () => {
	assert.ok(
		source.includes('var LDVH_GITHUB_URL = "https://github.com/dingminhua/ld-vibe-harness"'),
		"GitHub 常量须指向 ld-vibe-harness",
	);
	assert.ok(source.includes('"row.cheer": "鼓励一下"'));
	assert.ok(source.includes('"row.cheer": "Star on GitHub"'));
	assert.ok(source.includes('target: "_blank"'));
	assert.ok(source.includes('rel: "noopener noreferrer"'));
});

test("样式与本地化：两条 style 卡各自独立可摘，词条中英齐备", () => {
	assert.ok(source.includes("ldvh/client.css"), "设置样式卡须有独立标识");
	assert.ok(source.includes("ldvh/gate.css"), "提问卡覆写须有独立标识");
	assert.ok(source.includes('styleTag.dataset.plugin = "ld-vibe-harness"'));
	const zhStart = source.indexOf("var LDVH_ZH = {");
	const enStart = source.indexOf("var LDVH_EN = {");
	assert.ok(zhStart > 0 && enStart > zhStart, "须同时提供中英词条");
	const zhBlock = source.slice(zhStart, enStart);
	const enBlock = source.slice(enStart, source.indexOf("function computeIdError"));
	const keyOf = (line) => (line.match(/^\s*"([^"]+)":/m) ?? [])[1];
	const zhKeys = new Set(zhBlock.split("\n").map(keyOf).filter(Boolean));
	const enKeys = new Set(enBlock.split("\n").map(keyOf).filter(Boolean));
	for (const key of zhKeys) assert.ok(enKeys.has(key), `英文词条缺 ${key}`);
	for (const key of enKeys) assert.ok(zhKeys.has(key), `中文词条缺 ${key}`);
});
