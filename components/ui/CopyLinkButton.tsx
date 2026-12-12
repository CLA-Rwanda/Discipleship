"use client";

import { useState } from "react";
import { Link2, Check } from "lucide-react";

/** Copies `${origin}${path}` to the clipboard — used to hand admins a
 * shareable public check-in link without them having to type the URL. */
export function CopyLinkButton({ path, label }: { path: string; label: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    const url = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard API unavailable (e.g. insecure context) — fail silently.
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <button
      onClick={handleCopy}
      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold transition-all"
      style={{ fontFamily: "Barlow Condensed, sans-serif", background: copied ? "rgba(200,212,0,0.12)" : "rgba(91,45,142,0.12)", color: copied ? "#C8D400" : "#b47fea", border: `1px solid ${copied ? "rgba(200,212,0,0.3)" : "rgba(91,45,142,0.3)"}` }}
    >
      {copied ? <Check size={14} /> : <Link2 size={14} />}
      {copied ? "Link Copied" : label}
    </button>
  );
}
