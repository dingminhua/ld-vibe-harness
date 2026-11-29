# 隐私与数据声明（Privacy Notice）

**LD Vibe Harness（LDVH）全本地运行，不收集、不上报任何遥测数据、账号凭据或仓库源码。**

## 1. 本地存储范围

LDVH 仅在以下两类本地位置读写数据：

1. **宿主共享状态目录**：默认为 `~/.ldvh/`（可通过环境变量 `LDVH_DATA_DIR` 重定向隔离），存放：
   - `ldvh/governed-projects.yaml`：已登记受管辖项目的路径与别名；
   - `ldvh/web-preferences.yaml`：看板、把关开关与召回预算偏好；
   - `ldvh/gate-events.jsonl`：本地运行与门禁拦截事件账（环形保留最近 500 条）；
   - `ldvh/active-git-session.json`：临时会话署名缓存（120 秒有效）。
2. **已登记项目仓库内的事实源目录**：`<project>/ldvh-base/`（Goal、Milestone、Intent、Norm、Report、Pitfall、Friction），随项目 Git 仓库本地演进。

## 2. 网络访问边界

- **本地看板守护服务**：默认仅监听本机回环与局域网接口（`0.0.0.0:3299`），用于本机浏览器、局域网设备或 Antigravity MCP App 隧道访问，**不向任何外部服务器回传数据**。
- **联网调研子代理（`ldvh-researcher`）**：仅当您明确开启联网调研或手动批准 `ldvh_research_consult` 时，才由宿主执行联网检索；其余全部治理、召回与 Git Gate 校验均纯离线完成。

## 3. 随包发布承诺

本文件随 npm 发布包一同分发，用于向所有下游使用者明确上述数据边界。仓库通过 `scripts/check-pii.mjs` 与 CI 门禁阻止本机绝对路径、私钥与个人凭据进入发布产物。
