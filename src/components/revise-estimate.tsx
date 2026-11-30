import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { Sparkles, Square, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { Callout } from "@/components/callout";
import { LivePreview, type PartialDraft } from "@/app/estimates/new/new-estimate";
import { useDictation } from "@/app/estimates/new/dictation";
import { REVISE_MAX_CHARS, reviseEstimate, undoRevision } from "@/lib/estimate/revise";
import type { MarkupSettings } from "@/lib/pricing";

type Phase =
  | { kind: "idle" }
  | { kind: "streaming"; draft: PartialDraft; thinking?: string }
  | { kind: "done"; request: string }
  | { kind: "undone" }
  | { kind: "error"; message: string };

/**
 * "Not quite right?": the tradie says what to change (typed or by Talk) and the AI prices the estimate again from
 * where it stands, keeping everything else. The new lines build up underneath while it works, and Undo puts the
 * estimate back as it was.
 */
export function ReviseEstimate({
  estimateId,
  markup,
  gstRatePct,
  voiceHints,
}: {
  estimateId: string;
  markup: MarkupSettings;
  gstRatePct: number;
  voiceHints: string[];
}) {
  const [request, setRequest] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [undoing, setUndoing] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation({ value: request, onChange: setRequest, hints: voiceHints, canTidy: true });
  const busy = phase.kind === "streaming";

  async function revise() {
    if (busy || dictation.busy) return;
    const wanted = request.trim();
    if (wanted.length < 3) {
      setPhase({ kind: "error", message: "Say what you'd like changed." });
      boxRef.current?.focus();
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    let draft: PartialDraft = {};
    let thinking: string | undefined;
    setPhase({ kind: "streaming", draft });
    try {
      const result = await reviseEstimate(
        estimateId,
        wanted,
        {
          partial: (d) => {
            draft = d ?? draft;
            setPhase({ kind: "streaming", draft, thinking });
          },
          thinking: (t) => {
            thinking = t;
            setPhase({ kind: "streaming", draft, thinking });
          },
        },
        controller.signal,
      );
      if (result.ok) {
        setRequest("");
        setPhase({ kind: "done", request: wanted });
      } else if (result.aborted) {
        setPhase({ kind: "idle" });
      } else {
        setPhase({ kind: "error", message: result.error });
      }
    } catch (err) {
      console.error(err);
      setPhase({ kind: "error", message: "Changing the estimate failed. Try again." });
    }
  }

  async function undo() {
    setUndoing(true);
    const result = await undoRevision(estimateId).finally(() => setUndoing(false));
    setPhase(result.ok ? { kind: "undone" } : { kind: "error", message: result.error });
  }

  return (
    <section aria-labelledby="revise-title" className="no-print mt-6">
      {phase.kind === "done" && (
        <div className="mb-5">
          <Callout
          icon={Sparkles}
          title="Estimate updated"
          description={<>You asked: “{phase.request}”. Check the lines below before you send it.</>}
          actions={
            <Button
              label="Undo"
              variant="secondary"
              size="md"
              icon={<Icon icon={Undo2} />}
              isDisabled={undoing}
              onClick={undo}
            />
          }
          />
        </div>
      )}
      <>
          <h2 id="revise-title" className="px-1 text-(length:--text-body-size) font-medium text-(--color-text-primary)">
            {phase.kind === "undone" ? "Put back as it was. Anything else?" : phase.kind === "done" ? "Anything else?" : "Not quite right?"}
          </h2>
          <p className="mt-0.5 px-1 text-(length:--text-supporting-size) text-(--color-text-secondary)">
            Tell the AI what to change, and everything else stays as it is.
          </p>
          <div className="prompt-box mt-2" data-error={phase.kind === "error" || undefined}>
            <textarea
              ref={boxRef}
              id="revise-request"
              name="revise"
              rows={2}
              value={request}
              onChange={(e) => {
                setRequest(e.target.value.slice(0, REVISE_MAX_CHARS));
                if (phase.kind === "error") setPhase({ kind: "idle" });
              }}
              disabled={busy}
              readOnly={dictation.busy}
              aria-labelledby="revise-title"
              aria-invalid={phase.kind === "error" || undefined}
              aria-describedby={phase.kind === "error" ? "revise-error" : undefined}
              placeholder={dictation.supported ? "e.g. make the fence 30 m and take out the gate, or tap Talk" : "e.g. make the fence 30 m and take out the gate"}
              className="block min-h-20 w-full resize-none rounded-t-[1.75rem] bg-transparent px-5 pt-4 pb-1 text-base leading-relaxed text-(--color-text-primary) caret-(--color-accent) outline-none placeholder:text-(--color-text-secondary) disabled:opacity-60"
            />
            <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
              <div className="min-w-0">{!busy && dictation.button}</div>
              {busy ? (
                <Button
                  label="Stop"
                  variant="secondary"
                  className="rounded-full!"
                  icon={<Icon icon={Square} fill="currentColor" />}
                  onClick={() => abortRef.current?.abort()}
                />
              ) : (
                <Button label="Update estimate" variant="primary" className="rounded-full!" isDisabled={dictation.busy} onClick={revise} />
              )}
            </div>
          </div>
          {phase.kind === "error" && (
            <p id="revise-error" role="alert" className="mt-2 px-2 text-(length:--text-supporting-size) text-(--color-text-error)">
              {phase.message}
            </p>
          )}
          {dictation.statusLine && (
            <div aria-live="polite" className="mt-2 px-2">
              {dictation.statusLine}
            </div>
          )}
      </>

      {phase.kind === "streaming" && (
        <div className="mt-5" aria-busy="true">
          <LivePreview draft={phase.draft} thinking={phase.thinking} saving={false} markup={markup} gstRatePct={gstRatePct} />
        </div>
      )}
    </section>
  );
}
