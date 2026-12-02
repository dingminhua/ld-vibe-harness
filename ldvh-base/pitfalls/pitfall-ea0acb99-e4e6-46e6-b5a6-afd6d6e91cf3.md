---
title: 真实工作树使固定预算的召回测试误报
status: active
scope: 维护 LDVH 双源召回注入的预算、载体条款子行与实际送达 UID 回归测试，尤其是用真实项目工作树作为召回语料并断言固定预算下必有特定文本的用例。
trigger_signal: 修改 test/recall-injection.test.mjs 中依赖项目语料的固定预算断言，或调整召回渲染的预算裁剪时。
object_uid: ea0acb99-e4e6-46e6-b5a6-afd6d6e91cf3
fact_type_key: pitfall
created_at: 2026-12-01T23:39:51.743Z
change_log:
  - at: 2026-12-01T23:39:51.743Z
    provider: openai
    model: gpt-6.2-sol
    summary: 受控创建 Pitfall 对象
---

# 真实工作树使固定预算的召回测试误报

## 症状

`test/recall-injection.test.mjs:1152` 的「载体条款子行与 renderedFactUids」用例仍输出运行时载体条目，但缺少预期的 `↳ 相关条款` 子行。Node 抛出 `AssertionError [ERR_ASSERTION]: The input did not match the regular expression / {2}↳ 相关条款：[^\n]+\(L\d+-L\d+\)/`。首次失败记录见 `ldvh-shared-regression-45cc8b1dc.log:985`。

## 触发条件

旧用例以真实项目工作树作为召回语料，在固定的 3300 字节预算下要求条款子行出现。交接材料中的 A/B 在同一临时项目语料复现了这一条件，只向项目 `reports/` 添加一条有效调研 Report 就让断言由通过变为失败。

## 根因

测试把会随项目事实累积而变化的工作树当作固定语料。新增 Report 命中查询后参与输出并占用预算，条款子行随既有预算策略被裁去。A/B 中，无新增 Report 时实际交付 3220 字节并显示条款子行，加入 Report 后交付 3271 字节且缺少子行。3271 字节是已完成裁剪的交付大小。

## 解决

在 `test/recall-injection.test.mjs:1152` 中为用例建独立临时项目，写入固定 Norm，并在运行时相同的相对路径 `plugin-specs/commit-seal.yaml` 放入最小条款载体。保留真实的召回注入入口，1200 字节档验证子行被裁，4000 字节档验证显示 `signature` 条款和 `L9-L11` 行号。

## 规避

需要断言某行在给定预算下出现或消失时，用固定的最小语料复现竞争关系，并为裁剪与保留分别设定有实际观测的预算档。使用真实工作树的冒烟用例可核对 UTF-8 字节上限等不依赖具体候选集合的断言。遇到同类失败，先在同一语料只增减一个候选并比较交付文本与实际字节数。

## 验证

固定语料用例逐档检查 1200、1600、2000、2400、4000 字节上限，并把 `renderedFactUids` 与交付文本中的 UID 逐一比对。以 `node --test --test-name-pattern '载体条款子行' test/recall-injection.test.mjs` 单独复跑，结果为 `pass 1`、`fail 0`。Windows 全量日志 `ldvh-cross-host-final-a8faf6ac85.log:601` 记录该用例通过，`938` 行起的汇总为 890 通过、46 跳过、0 失败。此次观测覆盖该预算用例和交接材料中的单个 Report A/B。

## 影响与适用范围

适用于召回注入等有固定输出预算的测试，且断言受工作树中可变事实候选的数量或长度影响。这里观察到的是语料变化触发预期的裁剪，失败发生在对条款子行的测试断言。创建前对照 4 条 active Pitfall，未发现相同的归因落点和失败机制。
