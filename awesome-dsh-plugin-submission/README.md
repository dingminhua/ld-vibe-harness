# 市场收录目录（Awesome DSH Plugin Submission）

本目录存放本项目提交到 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 注册表的条目镜像与提交流程说明。

## 条目文件

- 镜像文件：[dingminhua__ld-vibe-harness.yml](dingminhua__ld-vibe-harness.yml)
- 根包已配置 `package.json` 的 `dsh.bundle.patch: ./cordis.patch.yml` 与 `dsh-plugin` 关键词，满足注册表收录前置条件。

## 提交流程

1. Fork `awesome-dsh-plugin/awesome-dsh-plugin` 并从最新 `main` 拉取分支（如 `add-ld-vibe-harness`）。
2. 将本目录下的 `dingminhua__ld-vibe-harness.yml` 复制到对方仓库的 `data/plugins/dingminhua__ld-vibe-harness.yml`（不要手工编辑对方的 `README.md`）。
3. 提交并开启 PR；确保 `description` 仅陈述仓库内已真实落地的能力。
