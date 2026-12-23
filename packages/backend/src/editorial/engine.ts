// Pipeline engine. Production defaults to the rule-based pipeline: deterministic prefilters,
// structure, copy and grouping/digests, with a single compact selection-score model call.
// `GAMESNEWS_PIPELINE_ENGINE=model` keeps the previous model-heavy pipeline as an explicit
// rollback/evaluation lever; it is read at call time so tests and operators can opt in without a rebuild.
export type PipelineEngine = "rules" | "model";

export function pipelineEngine(): PipelineEngine {
  return process.env.GAMESNEWS_PIPELINE_ENGINE === "model" ? "model" : "rules";
}

export const usesModelPipeline = (): boolean => pipelineEngine() === "model";
