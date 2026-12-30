import React from "react";
import type { Generation } from "../types";

export const GenBadge: React.FC<{ generation: Generation; compact?: boolean }> = ({
  generation,
  compact = false,
}) => {
  if (generation === "Unknown") return null;

  const isS1 = generation === "S1";
  const classes = isS1
    ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
    : "bg-sky-500/15 text-sky-300 border-sky-500/30";

  return (
    <span
      className={`inline-flex items-center rounded-full border font-semibold tracking-wide ${
        compact ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-[11px]"
      } ${classes}`}
    >
      {generation}
    </span>
  );
};
