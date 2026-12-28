// 无封面图游戏的确定性占位底图：按游戏名哈希分配柔和色调（兼容浅/深色主题）与首字母/短词徽标，保持 aspect-video 齐平。
const PALETTES = [
  "bg-accent-soft/75 border-accent/20 text-accent",
  "bg-bg-sunk border-line text-ink-2",
  "bg-hot/8 border-hot/20 text-hot",
  "bg-surface border-line-strong text-ink-2",
] as const;

function hashTitle(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function monogram(title: string): string {
  const clean = title.replace(/[《》〈〉「」『』【】™®©℠:：—–-]+/g, " ").trim();
  if (!clean) return "G";
  if (/\p{Script=Han}/u.test(clean)) {
    const han = [...clean.replace(/\s+/g, "")].slice(0, 2).join("");
    return han || "游";
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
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
      <span className={`font-bold leading-none tracking-[0.04em] ${glyphSize}`}>{monogram(title)}</span>
      {showLabel && (
        <span className="max-w-full truncate text-[9.5px] font-medium uppercase tracking-[0.06em] opacity-70">
          {label}
        </span>
      )}
    </div>
  );
}
