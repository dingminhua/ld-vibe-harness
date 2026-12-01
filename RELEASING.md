# 发布流程（Release Flow）

> 本文档是 `ld-vibe-harness`（LDVH）的权威发布流程。发布前请通读一遍，避免漏掉门禁、白名单或跨宿主清单同步。

## 1. AI 与维护者的分工边界

结合 npm 的 2FA 浏览器授权窗口（约 5 分钟超时，非 TTY 下会遮蔽授权链接并直接退出），固定分工如下：

| 角色 | 负责事项 |
| :--- | :--- |
| **AI** | 运行 `npm run check`（规则包生成 + Lint + 前端构建 + 隐私扫描 + 全量测试）、核对五份清单版本一致性、更新 `CHANGELOG.md`、受控预检与提交、打 Annotated Tag、`git push`、盯双平台 CI、直连核验上线与 shasum、创建或起草 GitHub Release |
| **维护者** | 在**自己的交互式终端**中执行 `npm login`（如需）与 `npm publish --access public`，并当场完成浏览器 2FA 确认 |

> **切勿**让 AI 代跑 `npm publish` 后转述授权链接；人工往返会耗尽约 5 分钟的 2FA 轮询窗口。

---

## 2. 每次发布的完整步骤

以目标版本号 `X.Y.Z`（例如 `0.1.0`）为例：

### 第 1 步：全量门禁与版权核对

```bash
npm run check
grep -F "Copyright (c) 2026 LaoDing" LICENSE
```

- `npm run check` 会依次执行 `npm run build:bundles`（生成规则包）、`eslint .`、`pnpm --dir web run build:dsh`、`node scripts/check-pii.mjs` 与 `node --test test/*.test.mjs`。
- 必须确保 `LICENSE` 版权主体保持为 `LaoDing`。

### 第 2 步：隐私扫描确认（不得跳过）

```bash
npm run check:pii
```

确认退出码为 `0`，未将本机用户路径、私钥、令牌或个人敏感信息带入源码或发布白名单。

### 第 3 步：核对五份清单版本一致

确认以下 5 个文件的 `version` 均已更新为 `X.Y.Z`：

- `package.json`
- `plugin.json`
- `.codex-plugin/plugin.json`
- `.claude-plugin/plugin.json`
- `adapters/dsh/package.json`

### 第 4 步：封存 `CHANGELOG.md`

在 `CHANGELOG.md` 顶部写入正式条目：

```markdown
## [X.Y.Z] - YYYY-MM-DD
```

按「新增 / 变更 / 修复 / 移除 / 升级提示」分组记录真实已落地的变更。

### 第 5 步：核对发布包产物

```bash
npm pack --dry-run
```

检查清单由 `package.json` 的 `files` 字段唯一控制，确认以下内容已包含在 tarball 中：
- `web/dist/`、`web/api-js/`、`web/shared-js/`、`web/package.json`（预编译看板与服务端，用户免手动编译）；
- `plugin.json`、`mcp_config.json`、`hooks.json`、`.mcp.json`、`.codex-plugin/plugin.json`、`.claude-plugin/plugin.json`、`cordis.patch.yml`、`assets/ldvh-plugin-icon-128.png`；
- `lib/`、`server/`、`hooks/`、`cli/`、`adapters/`、`skills/`、`agents/`、`rules/`、`plugin-specs/`（16 份运行期结构化规范 YAML）；
  （打包前 `prepack` 会自动运行 `npm run build:bundles && npm run build:web && node scripts/check-pii.mjs`，生成 `lib/recall-criteria.bundle.json`（5 types）与 `lib/operation-declarations.bundle.json`（27 ops），构建前端与预编译 API 并扫描隐私泄露；仓库内 `specs/` 与 `ldvh-base/` 仅作开发与本项目事实源使用，**不随 npm 包发布**）
- `docs/PRIVACY.md`、`docs/ARCHITECTURE.md`、`README.md`、`README.en.md`、`CHANGELOG.md`、`LICENSE`。
- 自动化守卫（`npm test` 内已覆盖）：根 `package.json` `dependencies` 必须覆盖 `web/api-js` 运行时依赖；远程自包含 MCP App（`ui://ldvh/app.html`）序列化体积必须 `< 1.5 MiB`（超 1.4 MiB 自动启用 gzip + `DecompressionStream`）。

### 第 6 步：受控提交、打 Tag 并推送（盯住双平台 CI）

```bash
git add package.json plugin.json .codex-plugin/plugin.json .claude-plugin/plugin.json adapters/dsh/package.json CHANGELOG.md
# 按 LDVH 受控提交规范，先调 ldvh_session_signature 获取真实路由；
# 若暂存区涉及 ldvh-base/、specs/ 或 plugin-specs/，提交前还须先调用 ldvh_precheck_git_commit 预检并核对 snapshot_identity
git tag -a vX.Y.Z -m "vX.Y.Z: <一句话中文说明>"
git push origin main
git push origin vX.Y.Z
```

等待 GitHub Actions `.github/workflows/ci.yml` 在 `ubuntu-latest` 与 `windows-latest` 上全部通过。

### 第 7 步：维护者在交互式终端发布到 npm

```bash
npm whoami
npm publish --access public
```

> **注意**：若启用了 npm 暂存发布（Staged Publishing），`npm publish` 返回 `PUT 202 Accepted` 并退出码 `0` 时，包可能还在处理队列中，需以第 8 步直连核验为准。

### 第 8 步：直连核验上线与 shasum

绕过本机代理缓存直接查询 npm Registry：

```bash
curl -s --noproxy '*' -H "Cache-Control: no-cache" https://registry.npmjs.org/ld-vibe-harness \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log('latest:',j['dist-tags']?.latest);console.log('has version:',!!j.versions?.['X.Y.Z']);console.log('published:',j.time?.['X.Y.Z'])})"
```

同时比对 `npm pack --dry-run` 的 `shasum` 与 registry 元数据一致。

### 第 9 步：创建 GitHub Release 与多宿主同步

1. **GitHub Release**：
   ```bash
   gh release create vX.Y.Z --title "vX.Y.Z — <一句话中文说明>" --notes-file <临时说明文件> --verify-tag
   ```
   （注意 `--verify-tag` 必须带上，标题使用破折号 `—`。）
2. **Antigravity**：
   - 在装有 `agy` CLI 的环境执行 `agy plugin validate --strict .` 校验清单；
   - 本机执行 `node cli/ldvh.mjs host setup --host antigravity --apply` 同步验证（自动通过 `/admin/reload-web` 热重载看板 Web API；若改动了 `server/`、`lib/` 或 `hooks/`，还须在插件管理页刷新 MCP 服务）；
   - 发布前核对 `docs/screenshots/*.png` 与当前界面一致，且不含本机绝对路径或非公开项目名称；
   - 如需上架官方 Antigravity Plugin Marketplace，按 `antigravity.google` 开发者文档提交流程提交版本化包体。
3. **DSH（Awesome DSH Plugin）**：
   - 如有能力变化，同步更新 `awesome-dsh-plugin-submission/dingminhua__ld-vibe-harness.yml` 并向 `awesome-dsh-plugin/awesome-dsh-plugin` 提 PR。
4. **Codex / Claude Code**：
   - 随 GitHub Release / npm 同步可用；Codex 可通过 `node cli/ldvh.mjs host setup --host codex --apply` 接入。
