"use client";

import React from "react";

const JSON_TOKEN_REGEX =
  /("(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g;

function highlightJsonLine(line: string, lineIdx: number): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  JSON_TOKEN_REGEX.lastIndex = 0;
  while ((match = JSON_TOKEN_REGEX.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }

    const token = match[0];
    let cls = "text-slate-300";
    if (token.startsWith('"')) {
      if (token.endsWith(":")) {
        cls = "text-cyan-300";
      } else {
        cls = "text-emerald-300";
      }
    } else if (token === "true" || token === "false") {
      cls = "text-violet-300";
    } else if (token === "null") {
      cls = "text-slate-500";
    } else {
      cls = "text-amber-300";
    }

    parts.push(
      <span key={`${lineIdx}-${tokenIdx++}`} className={cls}>
        {token}
      </span>
    );

    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }

  return parts;
}

export function JsonSyntaxBlock({ data }: { data: unknown }) {
  const formatted = JSON.stringify(data, null, 2) ?? "null";
  const lines = formatted.split("\n");

  return (
    <pre className="overflow-x-auto rounded-lg border border-[#1E293B] bg-[#090D16] p-3.5 font-mono text-[12px] leading-relaxed text-slate-300">
      <code>
        {lines.map((line, idx) => (
          <div key={idx} className="whitespace-pre">
            {highlightJsonLine(line, idx)}
          </div>
        ))}
      </code>
    </pre>
  );
}
