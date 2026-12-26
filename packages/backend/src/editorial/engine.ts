// Pipeline engine. Production defaults to `harness`, the editor Agent harness (analysis, event
// grouping, multi-report digests and weekly/monthly report overviews). `GAMESNEWS_PIPELINE_ENGINE=rules`
// and `GAMESNEWS_PIPELINE_ENGINE=model` remain available as explicit rollback/evaluation levers.
// It is read at call time so tests and operators can opt in without a rebuild. Unset or unknown
// values stay `harness`.
export type PipelineEngine = "harness" | "rules" | "model";

export function pipelineEngine(): PipelineEngine {
  const value = process.env.GAMESNEWS_PIPELINE_ENGINE;
  return value === "rules" || value === "model" ? value : "harness";
}

export const usesModelPipeline = (): boolean => pipelineEngine() === "model";

export const usesHarnessPipeline = (): boolean => pipelineEngine() === "harness";
