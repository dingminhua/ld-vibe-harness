import { createAntigravityHostSeams } from "./host-seams.js";
import { REVIEW_ASK_ANSWERS, REVIEW_ASK_POINTS } from "./review-ask.js";
import { buildResearchFingerprintTask } from "./research-consult.js";

export function createCodexHostSeams(dataPath) {
  const base = createAntigravityHostSeams({ dataPath });

  async function ask(args, pending, { point, task, choices }) {
    if (pending.needs_ask_question !== true || args.recordDecision) return pending;
    const reason = "当前 Codex 客户端未能提供原生选择题；请在对话里呈现题面和选项，收到真实答复后再记录。";
    const elicit = args.agent?.elicitLdvhChoice;
    if (typeof elicit !== "function") return { ...pending, host: "codex", reason };
    let reply;
    try {
      reply = await elicit(pending.question, pending.options, args.signal);
    } catch {
      return { ...pending, host: "codex", reason };
    }
    const index = reply?.action === "accept" ? pending.options.indexOf(reply.content?.choice) : -1;
    if (index < 0) {
      return {
        ...pending, host: "codex", asked: true, needs_ask_question: false,
        reason: "Codex 已结束此次征询，未收到选项答复。",
      };
    }
    const answer = choices[index];
    const recorded = await base.recordReviewAskDecision({
      point, task, fingerprint: pending.fingerprint,
      answer: answer === "research" ? REVIEW_ASK_ANSWERS.REVIEW : answer,
    });
    return {
      ...pending, host: "codex", decision: answer, asked: true, needs_ask_question: false, reason: undefined,
      ...(recorded.ok ? { at: recorded.value?.at } : { recordError: recorded.error?.message }),
    };
  }

  return {
    ...base,
    async requestReviewAsk(args) {
      return ask(args, await base.requestReviewAsk(args), {
        point: args.point, task: args.task,
        choices: [REVIEW_ASK_ANSWERS.REVIEW, REVIEW_ASK_ANSWERS.SELF, REVIEW_ASK_ANSWERS.SKIP],
      });
    },
    async requestResearchConsult(args) {
      return ask(args, await base.requestResearchConsult(args), {
        point: REVIEW_ASK_POINTS.RESEARCH, task: buildResearchFingerprintTask(args), choices: ["research", "skip"],
      });
    },
  };
}
