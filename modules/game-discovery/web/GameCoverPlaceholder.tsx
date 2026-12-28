// 无封面图游戏的确定性占位底图：按游戏名哈希分配柔和色调（兼容浅/深色主题）与首字母/短词徽标，保持 aspect-video 齐平。
import { coverMonogram } from "./game-display.ts";

const PALETTES = [
  "bg-accent-soft border-accent/25 text-accent",
  "bg-bg-sunk border-line text-ink",
  "bg-hot/10 border-hot/25 text-hot",
  "bg-surface border-line-strong text-ink",
] as const;

function hashTitle(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function GameCoverPlaceholder({
  title,
  label,
  className = "",
  size = "md",
}: {
  title: string;
  label?: string | null;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const palette = PALETTES[hashTitle(title) % PALETTES.length]!;
  const glyphSize = size === "lg" ? "text-[28px]" : size === "sm" ? "text-[14px]" : "text-[18px]";
  const showLabel = size !== "sm" && Boolean(label);

  return (
    <div
      aria-hidden="true"
      className={`flex aspect-video shrink-0 flex-col items-center justify-center gap-0.5 rounded-control border px-1.5 text-center select-none ${palette} ${className}`}
    >
      <span className={`font-bold leading-none tracking-[0.04em] ${glyphSize}`}>{coverMonogram(title)}</span>
      {showLabel && (
        <span className="max-w-full truncate text-[9.5px] font-medium uppercase tracking-[0.06em] text-ink-2">
          {label}
        </span>
      )}
    </div>
  );
}
