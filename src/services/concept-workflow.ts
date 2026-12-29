import { Repository } from "../db/repository";
import type { LearningCardRow, RenderJobRow } from "../db/types";
import { computeConceptKey, normalizeConceptText } from "../lib/concept";
import { enrichConceptPrompt } from "./llm";
import { type DispatchResult, dispatchJobToServ00 } from "./serv00-dispatcher";

export type ConceptWorkflowOutcome =
  | {
      kind: "cache_hit";
      card: LearningCardRow;
    }
  | {
      kind: "already_in_flight";
      job: RenderJobRow;
    }
  | {
      kind: "queued";
      job: RenderJobRow;
      dispatch: DispatchResult;
    };

/**
 * Orchestrates Steps [1] -> [2] Cache Check -> [3] Async Dispatch (202).
 * Shared between Telegram Bot handlers and Mini App Panel API.
 */
export async function submitConceptRequest(
  env: Env,
  repo: Repository,
  params: {
    rawConcept: string;
    telegramId: number;
    chatId: number;
    replyToMessageId?: number | null;
    forceRegenerate?: boolean;
  },
): Promise<ConceptWorkflowOutcome> {
  const conceptText = normalizeConceptText(params.rawConcept);
  const conceptKey = await computeConceptKey(conceptText);

  // Step [2]: Cache Check in Cloudflare D1
  if (!params.forceRegenerate) {
    const cached = await repo.findCardByConceptKey(conceptKey);
    if (cached) {
      await repo.incrementCardHitCount(conceptKey);
      return { kind: "cache_hit", card: cached };
    }

    const inFlight = await repo.findInFlightJobByConcept(conceptKey);
    if (inFlight) {
      return { kind: "already_in_flight", job: inFlight };
    }
  }

  // CF Worker (Router & LLM): enrich prompt
  const enriched = await enrichConceptPrompt(conceptText, env);

  const jobId = crypto.randomUUID();
  const job = await repo.createRenderJob({
    id: jobId,
    telegramId: params.telegramId,
    chatId: params.chatId,
    replyToMessageId: params.replyToMessageId ?? null,
    conceptKey,
    conceptText,
    enhancedPrompt: enriched.enhancedPrompt,
    forceRegenerate: Boolean(params.forceRegenerate),
  });

  // Step [3]: Async Dispatch (202) to Serv00 Compute Node
  const dispatch = await dispatchJobToServ00(env, job);
  if (dispatch.dispatched) {
    await repo.markJobDispatched(job.id);
  } else if (dispatch.error) {
    await repo.markJobDispatchError(job.id, dispatch.error);
  }

  const latestJob = (await repo.getJobById(job.id)) ?? job;
  return {
    kind: "queued",
    job: latestJob,
    dispatch,
  };
}
