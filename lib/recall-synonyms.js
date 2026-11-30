const FUNCTION_CHARS = new Set(
  "的了是在和与或一个这对就也都是而把被让从到向但并且还又会能要可以不没无这那什么你我他她它们所因如果现之其等该者",
);

/**
 * 封闭、确定性的 LDVH 与软件工程领域同义词组（零向量、可复算）。
 * 严禁收录泛词（如 系统/机制/规范/问题/处理/测试/文件/代码/修改/更新/规则/记录/报错/错误/检查/验证/目标/内容/结果/执行/项目/事实/载体/条目）。
 */
export const RECALL_SYNONYM_GROUPS = Object.freeze([
  ["commit", "git-gate", "提交", "受控提交"],
  ["hook", "hooks", "钩子", "拦截", "pretooluse", "preinvocation"],
  ["recall", "召回", "检索", "注入"],
  ["pitfall", "踩坑", "经验", "避坑"],
  ["friction", "摩擦", "阻碍", "卡点"],
  ["intent", "意图", "方向线"],
  ["milestone", "里程碑"],
  ["norm", "方向规范", "事实规范"],
  ["report", "报告", "调研"],
  ["subagent", "子代理", "子代", "代理"],
  ["signature", "签名", "署名", "验签"],
  ["auth", "鉴权", "权限", "认证", "token"],
  ["dashboard", "看板", "mcp-app"],
  ["crlf", "换行", "行尾"],
  ["windows", "win32", "短路径", "8.3"],
  ["bundle", "打包", "构建", "体积", "tarball"],
  ["timeout", "超时", "卡死", "挂起"],
  ["cache", "缓存", "陈旧", "stale"],
  ["retry", "重试", "幂等"],
  ["lock", "文件锁", "并发", "cas"],
  ["release", "发版", "发布", "npm"],
]);

function expandTargetTokens(term) {
  const normalized = String(term ?? "").trim().toLowerCase();
  if (normalized === "") return [];
  if (/^[a-z0-9._-]+$/i.test(normalized)) {
    return normalized.length >= 2 ? [normalized] : [];
  }
  const out = [];
  const runs = normalized.match(/[\u3400-\u9fff]+/g) ?? [];
  for (const run of runs) {
    for (let i = 0; i + 1 < run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (FUNCTION_CHARS.has(bigram[0]) && FUNCTION_CHARS.has(bigram[1])) continue;
      out.push(bigram);
    }
  }
  return out;
}

/**
 * 基于封闭同义词组对查询词做确定性扩展，兼容中文 2 字 bigram 粒度。
 */
export function expandQuerySynonyms(queryTokens, queryText = "", options = {}) {
  const rawTokens = Array.isArray(queryTokens)
    ? queryTokens.map((t) => String(t ?? "").trim().toLowerCase()).filter(Boolean)
    : [];
  const tokenSet = new Set(rawTokens);
  const textLower = typeof queryText === "string" ? queryText.toLowerCase() : "";
  const blocked = options?.blockedTokens instanceof Set
    ? options.blockedTokens
    : new Set(Array.isArray(options?.blockedTokens) ? options.blockedTokens : []);

  const synonyms = [];
  const seen = new Set();
  const sourceBySynonym = new Map();

  for (const group of RECALL_SYNONYM_GROUPS) {
    let matchedTrigger = null;
    for (const term of group) {
      const lower = term.toLowerCase();
      if (tokenSet.has(lower)) {
        matchedTrigger = term;
        break;
      }
      if (/[\u3400-\u9fff]{3,}/.test(lower) && textLower.includes(lower)) {
        matchedTrigger = term;
        break;
      }
    }
    if (matchedTrigger === null) continue;

    for (const term of group) {
      if (term.toLowerCase() === matchedTrigger.toLowerCase()) continue;
      for (const expanded of expandTargetTokens(term)) {
        if (expanded.length < 2) continue;
        if (tokenSet.has(expanded)) continue;
        if (blocked.has(expanded)) continue;
        if (!seen.has(expanded)) {
          seen.add(expanded);
          synonyms.push(expanded);
          sourceBySynonym.set(expanded, matchedTrigger);
        }
      }
    }
  }

  return { synonyms, sourceBySynonym };
}
