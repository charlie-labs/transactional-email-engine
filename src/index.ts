import type { Env } from "./env";
import {
  createCloudflareCronDependencies,
  createCloudflareDeliveryDependencies,
  createCloudflareRuntimeRepository,
  evaluateCloudflareAutomaticRuntimeSafety,
  type AutomaticRuntimeDecision,
} from "./runtime/cloudflare-adapters";
import {
  processScheduledStepDelivery,
  recoverScheduledStepIdFromQueuePayload,
  retryDelayMilliseconds,
  runCronEvaluation,
  ScheduledStepClaimedDeliveryError,
  ScheduledStepDeliveryInFlightError,
  validateScheduledStepQueuePayload,
  type CronDependencies,
  type CronResult,
  type DeliveryDependencies,
  type DeliveryResult,
  type ScheduledStepQueuePayload,
} from "./runtime/orchestrator";
import type { RuntimeRepository } from "./runtime/repository";
import { handleWebRequest } from "./web/router";

type RuntimeLogValue = boolean | number | readonly string[] | string;
export type RuntimeLogRecord = Readonly<Record<string, RuntimeLogValue>> & { event: string };

type QueueDeliveryOutcome = DeliveryResult["outcome"];

interface QueueBatchCounts {
  acknowledged: number;
  blocked: number;
  claimedHeldForManualReview: number;
  claimedRequeued: number;
  deadLettered: number;
  delivered: number;
  ignored: number;
  malformedWithoutSafeId: number;
  reconciliationFailures: number;
  retried: number;
  retryScheduled: number;
  runtimeFailures: number;
  sent: number;
  skipped: number;
  suspiciousPayloads: number;
}

export interface AutomaticRuntimeHandlerOperations {
  createCronDependencies(env: Env): CronDependencies;
  createDeliveryDependencies(env: Env): DeliveryDependencies;
  createRuntimeRepository(env: Env): RuntimeRepository;
  evaluateSafety(env: Env): AutomaticRuntimeDecision;
  now(): number;
  processDelivery(payload: ScheduledStepQueuePayload, deps: DeliveryDependencies, now: Date): Promise<DeliveryResult>;
  runCron(deps: CronDependencies, now: Date): Promise<CronResult>;
  writeLog(record: RuntimeLogRecord): void;
}

const DEFAULT_RUNTIME_OPERATIONS: AutomaticRuntimeHandlerOperations = {
  createCronDependencies: createCloudflareCronDependencies,
  createDeliveryDependencies: createCloudflareDeliveryDependencies,
  createRuntimeRepository: createCloudflareRuntimeRepository,
  evaluateSafety: evaluateCloudflareAutomaticRuntimeSafety,
  now: () => Date.now(),
  processDelivery: (payload, deps, now) => processScheduledStepDelivery(payload, deps, now),
  runCron: (deps, now) => runCronEvaluation(deps, now),
  writeLog: (record) => console.info(JSON.stringify(record)),
};

function runtimeOperations(overrides: Partial<AutomaticRuntimeHandlerOperations>): AutomaticRuntimeHandlerOperations {
  return { ...DEFAULT_RUNTIME_OPERATIONS, ...overrides };
}

function automaticRuntimeBlockedClassification(decision: AutomaticRuntimeDecision): string {
  if (decision.classifications.includes("one-off-test-send-profile")) return "one-off-test-send-profile";
  return decision.classifications.includes("runtime-safety-config-invalid")
    ? "runtime-safety-config-invalid"
    : "global-safety-controls-blocked";
}

function emptyQueueBatchCounts(delivered: number): QueueBatchCounts {
  return {
    acknowledged: 0,
    blocked: 0,
    claimedHeldForManualReview: 0,
    claimedRequeued: 0,
    deadLettered: 0,
    delivered,
    ignored: 0,
    malformedWithoutSafeId: 0,
    reconciliationFailures: 0,
    retried: 0,
    retryScheduled: 0,
    runtimeFailures: 0,
    sent: 0,
    skipped: 0,
    suspiciousPayloads: 0,
  };
}

function countDeliveryOutcome(counts: QueueBatchCounts, outcome: QueueDeliveryOutcome): void {
  if (outcome === "dead-lettered") counts.deadLettered += 1;
  else if (outcome === "ignored") counts.ignored += 1;
  else if (outcome === "retry-scheduled") counts.retryScheduled += 1;
  else if (outcome === "sent") counts.sent += 1;
  else counts.skipped += 1;
}

async function reconcileBeforeAcknowledgement(
  repository: RuntimeRepository,
  scheduledStepId: string,
  mode: "manual-review" | "retryable",
  now: number,
): Promise<"held-for-manual-review" | "none" | "released-for-retry"> {
  return repository.reconcileQueuedStepBeforeAcknowledgedDelivery(
    scheduledStepId,
    now,
    now + retryDelayMilliseconds(0),
    mode === "manual-review" ? "queue_payload_suspicious_manual_review" : "queue_delivery_blocked_global_safety",
    mode,
  );
}

export function handleAutomaticRuntimeScheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  overrides: Partial<AutomaticRuntimeHandlerOperations> = {},
): void {
  const operations = runtimeOperations(overrides);
  const decision = operations.evaluateSafety(env);
  if (!decision.authorized) {
    operations.writeLog({
      authorized: false,
      classification: automaticRuntimeBlockedClassification(decision),
      event: "automatic_runtime_scheduled_blocked",
    });
    return;
  }

  const invocationTime = operations.now();
  const completion = Promise.resolve()
    .then(() => operations.runCron(operations.createCronDependencies(env), new Date(invocationTime)))
    .then((result) => operations.writeLog({
      contactsEvaluated: result.contactsEvaluated,
      enrollmentsCreatedOrLoaded: result.enrollmentsCreatedOrLoaded,
      event: "automatic_runtime_scheduled_completed",
      pagesScanned: result.pagesScanned,
      queueFailures: result.queueFailures,
      queued: result.queued,
      workflowsScanned: result.workflowsScanned,
    }))
    .catch(() => operations.writeLog({
      event: "automatic_runtime_scheduled_failed",
      retryable: true,
    }));
  ctx.waitUntil(completion);
}

export async function handleAutomaticRuntimeQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  overrides: Partial<AutomaticRuntimeHandlerOperations> = {},
): Promise<void> {
  const operations = runtimeOperations(overrides);
  const decision = operations.evaluateSafety(env);
  const counts = emptyQueueBatchCounts(batch.messages.length);
  let earlyRepository: RuntimeRepository | undefined;
  let deliveryDependencies: DeliveryDependencies | undefined;
  let deliveryDependenciesUnavailable = false;

  const acknowledge = (message: Message<unknown>): void => {
    message.ack();
    counts.acknowledged += 1;
  };
  const retry = (message: Message<unknown>): void => {
    message.retry();
    counts.retried += 1;
  };
  const repositoryForEarlyReconciliation = (): RuntimeRepository => {
    earlyRepository ??= operations.createRuntimeRepository(env);
    return earlyRepository;
  };

  for (const message of batch.messages) {
    let payload: ScheduledStepQueuePayload;
    try {
      payload = validateScheduledStepQueuePayload(message.body);
    } catch {
      const scheduledStepId = recoverScheduledStepIdFromQueuePayload(message.body);
      if (scheduledStepId === undefined) {
        counts.malformedWithoutSafeId += 1;
        acknowledge(message);
        continue;
      }
      counts.suspiciousPayloads += 1;
      try {
        const reconciliation = await reconcileBeforeAcknowledgement(
          repositoryForEarlyReconciliation(),
          scheduledStepId,
          "manual-review",
          operations.now(),
        );
        if (reconciliation === "held-for-manual-review") counts.claimedHeldForManualReview += 1;
        acknowledge(message);
      } catch {
        counts.reconciliationFailures += 1;
        retry(message);
      }
      continue;
    }

    if (!decision.authorized) {
      counts.blocked += 1;
      try {
        const reconciliation = await reconcileBeforeAcknowledgement(
          repositoryForEarlyReconciliation(),
          payload.scheduledStepId,
          "retryable",
          operations.now(),
        );
        if (reconciliation === "held-for-manual-review") counts.claimedHeldForManualReview += 1;
        acknowledge(message);
      } catch {
        counts.reconciliationFailures += 1;
        retry(message);
      }
      continue;
    }

    if (deliveryDependencies === undefined && !deliveryDependenciesUnavailable) {
      try {
        deliveryDependencies = operations.createDeliveryDependencies(env);
      } catch {
        deliveryDependenciesUnavailable = true;
      }
    }
    if (deliveryDependencies === undefined) {
      counts.runtimeFailures += 1;
      retry(message);
      continue;
    }

    try {
      const result = await operations.processDelivery(payload, deliveryDependencies, new Date(operations.now()));
      countDeliveryOutcome(counts, result.outcome);
      acknowledge(message);
    } catch (error) {
      counts.runtimeFailures += 1;
      if (error instanceof ScheduledStepClaimedDeliveryError) {
        try {
          const recovery = await deliveryDependencies.repository.recoverSendingStepAfterRuntimeFailure(
            payload.scheduledStepId,
            operations.now(),
          );
          if (recovery === "held-for-manual-review") {
            counts.claimedHeldForManualReview += 1;
            acknowledge(message);
            continue;
          }
          if (recovery === "requeued-for-redelivery") counts.claimedRequeued += 1;
        } catch {
          // Retry without exposing the failure or changing a claim we could not safely classify.
        }
      } else if (error instanceof ScheduledStepDeliveryInFlightError) {
        // A concurrent active claim remains owned by the other invocation; retry this delivery unchanged.
      }
      retry(message);
    }
  }

  operations.writeLog({
    ...counts,
    event: "automatic_runtime_queue_batch_completed",
    safetyAuthorized: decision.authorized,
    ...(decision.authorized ? {} : { safetyClassification: automaticRuntimeBlockedClassification(decision) }),
  });
}

export default {
  fetch(request, env): Promise<Response> {
    return handleWebRequest(request, env);
  },

  scheduled(controller, env, ctx): void {
    handleAutomaticRuntimeScheduled(controller, env, ctx);
  },

  queue(batch, env): Promise<void> {
    return handleAutomaticRuntimeQueue(batch, env);
  },
} satisfies ExportedHandler<Env>;
