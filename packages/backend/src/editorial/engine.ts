// Pipeline engine. Production defaults to the rule-based pipeline: deterministic prefilters,
// structure, copy and grouping/digests, with a single compact selection-score model call.
// `GAMESNEWS_PIPELINE_ENGINE=model` keeps the previous model-heavy pipeline as an explicit
// rollback/evaluation lever; `hybrid` merges score, structure and copy into one model call per
// article while keeping model grouping/digests and rule card dedupe. `harness` enables the
// analysis-stage editor Agent harness (item 134), which runs separately from content.analyze and
// keeps the existing grouping/digest paths. It is read at call time so tests and operators can opt
// in without a rebuild. Unset or unknown values stay `rules`.
export type PipelineEngine = "rules" | "model" | "hybrid" | "harness";

export function pipelineEngine(): PipelineEngine {
  const value = process.env.GAMESNEWS_PIPELINE_ENGINE;
  return value === "model" || value === "hybrid" || value === "harness" ? value : "rules";
}

export const usesModelPipeline = (): boolean => pipelineEngine() === "model";

export const usesHybridPipeline = (): boolean => pipelineEngine() === "hybrid";

export const usesHarnessPipeline = (): boolean => pipelineEngine() === "harness";
