"use client";

/** The take-profit and stop-loss fields the deal ticket and the levels dialog share: each level, what it would realise, and why it is refused. */

import { useId, type ReactNode } from "react";

import type { LevelKind } from "@/lib/engine/types";
import { formatUsd } from "@/lib/fixed";
import type { LevelCheck, LevelFields, StopMode } from "@/lib/level-check";
import { GUARANTEE_NOTE } from "@/lib/guaranteed-words";
import { describeEstimate, headline, LEVELS_HELP, levelName, TRAIL_NOTE } from "@/lib/level-words";

import { AMOUNT_INPUT } from "./amount-input";
import { Term } from "./house/Panel";

/** In the levels dialog: its notice's place under each field, which shows it while a refusal names that field. */
interface InDialog {
  notice: (kind: LevelKind) => ReactNode;
}

const INPUT = "mt-1 min-h-11 w-full rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow aria-invalid:border-ember";
const FIELD: Record<LevelKind, "takeProfit" | "stopLoss"> = { take_profit: "takeProfit", stop_loss: "stopLoss" };
const KINDS: readonly LevelKind[] = ["take_profit", "stop_loss"];
const STOP_MODES: readonly (readonly [StopMode, string])[] = [["price", "Stop loss price"], ["trail", "Trailing stop"]];

/**
 * The two fields under `title`, whose help explains how a level triggers and fills, with the check's note
 * under them. A refusal names the price it is measured from, which moves with the market, so the fields
 * describe themselves by the whole text while only its unchanging first sentence is read out as it changes.
 * In the dialog (`dialog`), whose title and help show above them, the fields stand one under the other, each
 * with its own problem under it, and a refusal that names a field under that field. Where the server takes a
 * trailing stop (`trails`), the stop is chosen as a price or as a distance in percent, and its field follows the choice. Where the market offers
 * a guaranteed stop (`check.guarantee`), a stop loss price may be guaranteed, with the premium it would charge said under the choice.
 */
export function LevelInputs({ title, check, fields, onChange, trails, dialog, takeProfitOnly = false }: { title: string; check: LevelCheck; fields: LevelFields; onChange: (next: LevelFields) => void; trails: boolean; dialog?: InDialog; takeProfitOnly?: boolean }) {
  const id = useId();
  const problems = [check.problems.take_profit, check.problems.stop_loss, check.general].filter((p) => p !== null);
  // In the dialog each field's problem shows under it, so the list under both holds only the one that concerns neither.
  const listed = dialog === undefined ? problems : [check.general].filter((p) => p !== null);
  return (
    <fieldset className="mt-4">
      <legend className={dialog === undefined ? "text-caption text-fg-2" : "sr-only"}>{dialog === undefined ? <Term label={title} tip={LEVELS_HELP} /> : title}</legend>
      <div className={`mt-1 grid gap-2 ${dialog === undefined && !takeProfitOnly ? "grid-cols-2" : "grid-cols-1"}`}>
        {KINDS.filter((kind) => !takeProfitOnly || kind === "take_profit").map((kind) => {
          const estimate = check.estimates[kind];
          const own = dialog === undefined ? "" : ` ${id}-${kind}-problem`;
          // The stop's field holds a distance in percent while a trailing stop is chosen.
          const field = trails && kind === "stop_loss" && fields.stopMode === "trail" ? "trail" : FIELD[kind];
          return (
            <div key={kind}>
              <label htmlFor={`${id}-${kind}`} className="block text-label text-fg-3">{field === "trail" ? "Trailing distance (%)" : levelName(kind, true)}</label>
              <input {...AMOUNT_INPUT} id={`${id}-${kind}`} value={fields[field]} inputMode="decimal" maxLength={24} aria-invalid={check.problems[kind] !== null} aria-describedby={`${id}-${kind}-estimate${own} ${id}-problems`}
                onChange={(event) => onChange({ ...fields, [field]: event.target.value })} className={INPUT} />
              <p id={`${id}-${kind}-estimate`} className="mt-1 text-label leading-relaxed text-fg-3">{field === "trail" ? (check.trailNote ?? "") : estimate === null ? "" : describeEstimate(kind, estimate, formatUsd, check.estimatedOn, kind === "stop_loss" && check.named.guaranteed)}</p>
              {dialog !== undefined && (
                <div id={`${id}-${kind}-problem`} className="text-label leading-relaxed text-ember">
                  {check.problems[kind] !== null && <p className="mt-1">{check.problems[kind]}</p>}
                  {dialog.notice(kind)}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {trails && (
        <div role="radiogroup" aria-label="Type of stop" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label text-fg-2">
          {STOP_MODES.map(([mode, label]) => (
            <label key={mode} className="flex min-h-6 items-center gap-1.5">
              <input type="radio" name={`${id}-stop-mode`} checked={fields.stopMode === mode} onChange={() => onChange({ ...fields, stopMode: mode })} className="accent-glow focus-visible:outline-2 focus-visible:outline-glow" />
              {label}
            </label>
          ))}
        </div>
      )}
      {trails && fields.stopMode === "trail" && <p className="mt-1 text-label leading-relaxed text-fg-3">{TRAIL_NOTE}</p>}
      {check.guarantee && !takeProfitOnly && (
        <div className="mt-2 text-label text-fg-2">
          {!(trails && fields.stopMode === "trail") && <label className="flex min-h-6 items-center gap-1.5">
            <input type="checkbox" checked={check.named.guaranteed} disabled={check.named.stopLoss === null} aria-describedby={[check.named.guaranteed ? `${id}-guarantee` : null, check.guaranteeNote !== null ? `${id}-premium` : null].filter((part) => part !== null).join(" ") || undefined} onChange={(event) => onChange({ ...fields, guaranteed: event.target.checked })} className="accent-glow focus-visible:outline-2 focus-visible:outline-glow" />
            Guarantee this stop loss
          </label>}
          {check.named.guaranteed && <p id={`${id}-guarantee`} className="mt-1 leading-relaxed text-fg-3">{GUARANTEE_NOTE}</p>}
          {check.guaranteeRange !== null && <p id={`${id}-range`} className="mt-1 leading-relaxed text-fg-3">{check.guaranteeRange}</p>}
          {check.guaranteeNote !== null && <p id={`${id}-premium`} className="mt-1 leading-relaxed text-fg-3">{check.guaranteeNote}</p>}
        </div>
      )}
      {check.note !== null && <p className="mt-1 text-label leading-relaxed text-fg-3">{check.note}</p>}
      <div id={`${id}-problems`} className="space-y-1 text-label leading-relaxed text-ember">
        {listed.map((p) => <p key={p} className="mt-1">{p}</p>)}
      </div>
      <p aria-live="polite" className="sr-only">{problems.map(headline).join(" ")}</p>
    </fieldset>
  );
}
