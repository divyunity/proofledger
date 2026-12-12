"use client";

import React, { useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  Badge,
  Bar,
  BrandMark,
  Button,
  Check,
  Connector,
  Count,
  Stage,
  States,
  Window,
  type Act,
} from "./kit";
import "./proofledger-look.css";
import "./hero.css";

interface HeroSceneState {
  verified: boolean;
  captured: boolean;
  settledReceipt: boolean;
}

const INITIAL: HeroSceneState = {
  verified: false,
  captured: false,
  settledReceipt: false,
};

const POSTER: HeroSceneState = {
  verified: true,
  captured: true,
  settledReceipt: true,
};

const REST = {
  wide: { x: 520, y: 268 },
  compact: { x: 300, y: 290 },
};

const VERIFICATION_ROWS = [
  { id: "item-001 · POSITIVE", verdict: "ACCEPTED" as const, amount: "$0.20" },
  { id: "item-086 · NEGATIVE", verdict: "REJECTED" as const, amount: "$0.00" },
  { id: "item-098 · REVIEW", verdict: "REVIEW_REQUIRED" as const, amount: "$0.00" },
];

async function heroScript(a: Act<HeroSceneState>) {
  await a.wait(700);
  a.mark("verify");
  if (a.layout !== "compact") {
    await a.move({ at: "verify-btn", x: 0.78, y: 0.55 });
    await a.wait(220);
    await a.click();
  }
  await a.set({ verified: true });
  await a.wait(950);

  a.mark("capture");
  await a.move({ at: "capture-btn", x: 0.78, y: 0.55 });
  await a.wait(220);
  await a.click();
  await a.set({ captured: true });
  await a.wait(360);
  await a.set({ settledReceipt: true });
  await a.move("rest");
  await a.wait(2500);

  // Clean reverse stagger reset
  await a.set({ settledReceipt: false });
  await a.wait(320);
  await a.set({ captured: false });
  await a.wait(180);
  await a.set(INITIAL);
  await a.wait(500);
}

function SidebarRail() {
  return (
    <div className="pl-side">
      <div className="pl-side__brand">
        <span className="pl-side__mark">PL</span>
        <span className="pl-side__name">ProofLedger</span>
      </div>
      <div className="pl-side__nav">
        <Bar w={10} h={10} r={3} tone={3} />
        <span>Overview</span>
      </div>
      <div className="pl-side__nav" data-on>
        <Bar w={10} h={10} r={3} tone={5} />
        <span>Verification</span>
      </div>
      <div className="pl-side__nav">
        <Bar w={10} h={10} r={3} tone={3} />
        <span>Settlement</span>
      </div>
      <div className="pl-side__nav">
        <Bar w={10} h={10} r={3} tone={2} />
        <Bar w={58} h={5} tone={2} />
      </div>
    </div>
  );
}

const fmtUsd = (n: number) => `$${n.toFixed(2)}`;

export function ProofLedgerHeroStage({
  showReplay = true,
}: {
  showReplay?: boolean;
}) {
  const [runKey, setRunKey] = useState(0);

  return (
    <div className="space-y-2.5">
      <div className="look-proofledger pl-hero">
        <Stage<HeroSceneState>
          key={runKey}
          width={680}
          height={360}
          compact={{ below: 560, width: 358, height: 340 }}
          initial={INITIAL}
          poster={POSTER}
          script={heroScript}
          cursor={{ at: REST, style: "arrow", ripple: true }}
        >
          {(s, rect, layout) => {
            const compact = layout === "compact";
            const summaryRect = rect("capture-btn");
            const receiptRect = rect("receipt-card");

            return (
              <>
                <Window
                  url="app.proofledger.dev/contracts/ctr_bench_a"
                  className="pl-hero-win"
                  sidebarWidth={128}
                  sidebar={compact ? undefined : <SidebarRail />}
                >
                  <div className="pl-main">
                    <div className="pl-head">
                      <div className="pl-head__title">Benchmark A · Verification</div>
                      <div className="pl-head__sub">$20.00 Hold</div>
                    </div>

                    <div className="pl-summary">
                      <div className="pl-summary__eligible">
                        <span className="pl-summary__label">
                          {s.captured ? "Captured Settlement" : "Verified Eligible"}
                        </span>
                        <span className="pl-summary__val">
                          <Count
                            value={s.verified ? 17 : 0}
                            duration={750}
                            format={fmtUsd}
                          />
                        </span>
                      </div>

                      <div className="pl-summary__actions">
                        {!compact && (
                          <Button
                            data-target="verify-btn"
                            variant="secondary"
                            size="small"
                            icon={s.verified ? <Check on size={11} /> : undefined}
                          >
                            {s.verified ? "Verified 85/100" : "Run Verification"}
                          </Button>
                        )}
                        <Button
                          data-target="capture-btn"
                          variant="primary"
                          size="small"
                          icon={s.captured ? <Check on size={11} /> : undefined}
                        >
                          {s.captured ? "Settled" : "Capture $17.00"}
                        </Button>
                      </div>
                    </div>

                    <div className="pl-rows">
                      {VERIFICATION_ROWS.map((row) => {
                        const verdictState = s.verified ? row.verdict : "PENDING";

                        return (
                          <div
                            key={row.id}
                            className="pl-vrow"
                            data-highlight={
                              s.verified && row.verdict === "ACCEPTED"
                                ? ""
                                : undefined
                            }
                          >
                            <span className="pl-vrow__id">{row.id}</span>
                            <States
                              value={verdictState}
                              states={{
                                PENDING: <Badge tone="neutral" dot>Pending</Badge>,
                                ACCEPTED: <Badge tone="success" dot>Accepted</Badge>,
                                REJECTED: <Badge tone="danger" dot>Rejected</Badge>,
                                REVIEW_REQUIRED: <Badge tone="warning" dot>Review</Badge>,
                              }}
                            />
                            <span className="pl-vrow__amt">
                              {s.verified ? row.amount : "$0.00"}
                            </span>
                          </div>
                        );
                      })}

                      {/* Quiet placeholder filler bleeding past bottom crop */}
                      {[68, 54].map((w, idx) => (
                        <div key={idx} className="pl-vrow">
                          <Bar w={w} h={6} tone={3} />
                          <Bar w={46} h={16} r={8} tone={1} />
                          <Bar w={28} h={6} tone={2} />
                        </div>
                      ))}
                    </div>
                  </div>
                </Window>

                {!compact &&
                  summaryRect.width > 0 &&
                  receiptRect.width > 0 && (
                    <Connector
                      show={s.settledReceipt}
                      from={{
                        x: receiptRect.x + receiptRect.width,
                        y: receiptRect.y + 32,
                      }}
                      to={{
                        x: summaryRect.x + summaryRect.width / 2,
                        y: summaryRect.y + summaryRect.height,
                      }}
                      route="step"
                    />
                  )}

                {/* Satellite Stripe Settlement Receipt */}
                <div
                  className="pl-receipt"
                  data-target="receipt-card"
                  data-show={s.settledReceipt || undefined}
                >
                  <div className="pl-receipt__head">
                    <div className="pl-receipt__brand">
                      <BrandMark brand="stripe" size={16} />
                      <span>Stripe Capture</span>
                    </div>
                    <Badge tone={s.captured ? "success" : "neutral"}>
                      {s.captured ? "SETTLED" : "PENDING"}
                    </Badge>
                  </div>
                  <div className="pl-receipt__meta">
                    <span>Approved Units</span>
                    <span className="pl-receipt__hash">85 / 100</span>
                  </div>
                  <div className="pl-receipt__meta">
                    <span>Receipt Hash</span>
                    <span className="pl-receipt__hash">sha256:8f31c…e9b</span>
                  </div>
                  <div className="pl-receipt__total">
                    <span className="pl-receipt__total-label">Captured</span>
                    <span className="pl-receipt__total-amt">$17.00</span>
                  </div>
                </div>

                <span
                  data-target="rest"
                  style={{
                    position: "absolute",
                    left: REST[layout].x,
                    top: REST[layout].y,
                  }}
                />
              </>
            );
          }}
        </Stage>
      </div>

      {showReplay && (
        <div className="flex items-center justify-between text-xs text-slate-500 px-1">
          <span>
            Interactive Stageshow product preview · Verify deliverables before
            partial capture
          </span>
          <button
            type="button"
            onClick={() => setRunKey((k) => k + 1)}
            className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-[#635BFF]"
          >
            <RotateCcw className="h-3 w-3" />
            Replay
          </button>
        </div>
      )}
    </div>
  );
}
