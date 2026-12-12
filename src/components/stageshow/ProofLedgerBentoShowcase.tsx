"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import {
  Badge,
  Bar,
  Button,
  Check,
  Connector,
  Count,
  Stage,
  States,
  Window,
  type Act,
  type Rect,
} from "./kit";
import "./proofledger-look.css";
import "./bento.css";

interface Beat {
  on: boolean;
}

const BEFORE: Beat = { on: false };
const AFTER: Beat = { on: true };
const LEAD = 350;
const STEP = 110;

const playBeat = (idx: number) => async (a: Act<Beat>) => {
  await a.wait(LEAD + idx * STEP);
  await a.set({ on: true });
};

const PLAY_BEATS = [
  playBeat(0),
  playBeat(1),
  playBeat(2),
  playBeat(3),
] as const;

function usePictureWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(340);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const raf = requestAnimationFrame(() => {
      setWidth(Math.max(1, node.getBoundingClientRect().width));
    });
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(Math.max(1, w));
    });
    observer.observe(node);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);
  return [ref, width] as const;
}

function VerificationHeroTile() {
  const [ref, width] = usePictureWidth();
  const compact = width < 520;
  return (
    <section className="plb-tile plb-tile--verify">
      <p className="plb-copy">
        <b>Verify every deliverable.</b> Deterministic policy rules catch invalid labels
        and duplicate records before any card is captured.
      </p>
      <div ref={ref} className="plb-picture">
        <Stage<Beat>
          width={width}
          height={252}
          initial={BEFORE}
          poster={AFTER}
          play="once"
          script={PLAY_BEATS[0]}
          className="look-proofledger plb-stage"
        >
          {(s) => (
            <Window
              title="Benchmark A Verification"
              className="plb-win"
              sidebarWidth={136}
              sidebar={
                compact ? undefined : (
                  <div style={{ padding: "12px 10px", display: "grid", gap: 6 }}>
                    <Bar w={84} h={8} tone={4} />
                    <Bar w={68} h={6} tone={2} />
                    <Bar w={76} h={6} tone={2} />
                  </div>
                )
              }
            >
              <div className="plb-win-body">
                {[
                  { id: "item-001", ok: true, amt: "$0.20" },
                  { id: "item-086", ok: false, amt: "$0.00" },
                ].map((r) => (
                  <div key={r.id} className="plb-win-row">
                    <span className="plb-win-row__id">{r.id}</span>
                    <States
                      value={s.on ? (r.ok ? "ok" : "bad") : "wait"}
                      states={{
                        wait: <Badge tone="neutral">Checking</Badge>,
                        ok: (
                          <Badge tone="success" dot>
                            Accepted
                          </Badge>
                        ),
                        bad: (
                          <Badge tone="danger" dot>
                            Rejected
                          </Badge>
                        ),
                      }}
                    />
                    <span className="plb-win-row__amt">{s.on ? r.amt : "$0.00"}</span>
                  </div>
                ))}
                {[64, 78, 52].map((w, idx) => (
                  <div key={idx} className="plb-win-row">
                    <Bar w={w} h={6} tone={3} />
                    <Bar w={52} h={16} r={8} tone={1} />
                    <Bar w={26} h={6} tone={2} />
                  </div>
                ))}
              </div>
            </Window>
          )}
        </Stage>
      </div>
    </section>
  );
}

function YieldStatTile() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      { threshold: 0.05 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section className="plb-tile plb-tile--yield" data-dark>
      <div ref={ref} className="plb-stat">
        <span className="plb-stat__lead">Verified Settlement Ratio</span>
        <span className="plb-stat__num">
          <Count value={visible ? 85 : 20} duration={950} />
          <span className="plb-stat__unit">%</span>
        </span>
        <span className="plb-stat__sub">
          $17.00 captured against $20.00 manual-capture Stripe hold.
        </span>
      </div>
    </section>
  );
}

function PrivacyVaultTile() {
  const [ref, width] = usePictureWidth();
  return (
    <section className="plb-tile plb-tile--privacy">
      <p className="plb-copy">
        <b>Ground truth stays sealed.</b> Vendors inspect deterministic rejection codes
        without seeing private buyer reference labels.
      </p>
      <div ref={ref} className="plb-picture">
        <Stage<Beat>
          width={width}
          height={186}
          initial={BEFORE}
          poster={AFTER}
          play="once"
          script={PLAY_BEATS[1]}
          className="look-proofledger plb-stage"
        >
          {(s) => (
            <div className="plb-vault" data-on={s.on || undefined}>
              <div className="plb-vault__row">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                  <Lock className="h-3 w-3 text-[#635BFF]" />
                  expected_label
                </span>
                <Badge tone="accent">PRIVATE</Badge>
              </div>
              <div className="plb-vault__row">
                <span>vendor_receipt</span>
                <Badge tone="danger">LABEL_MISMATCH</Badge>
              </div>
                <div className="plb-vault__row">
                <span>export_policy</span>
                <Badge tone={s.on ? "success" : "neutral"}>
                  {s.on ? "REDACT_GOLD" : "SEALED"}
                </Badge>
              </div>
            </div>
          )}
        </Stage>
      </div>
    </section>
  );
}

function AllocationTile() {
  const [ref, width] = usePictureWidth();
  return (
    <section className="plb-tile plb-tile--alloc">
      <p className="plb-copy">
        <b>Zero duplicate charges.</b> Unique identity locks block double-billing across
        retries, corrections, and billing modes.
      </p>
      <div ref={ref} className="plb-picture">
        <Stage<Beat>
          width={width}
          height={186}
          initial={BEFORE}
          poster={AFTER}
          play="once"
          script={PLAY_BEATS[2]}
          className="look-proofledger plb-stage"
        >
          {(s) => (
            <div className="plb-alloc">
              <div className="plb-alloc__head">
                <span className="font-mono-tech">item-042 · Unique Key</span>
                <Badge tone={s.on ? "success" : "neutral"}>
                  {s.on ? "LOCKED" : "READY"}
                </Badge>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span>Receipt Snapshot v2</span>
                <span className="font-mono-tech font-semibold text-slate-900">
                  $17.00
                </span>
              </div>
              <div className="flex justify-end">
                <Button
                  variant={s.on ? "primary" : "secondary"}
                  size="small"
                  icon={s.on ? <Check on size={11} /> : undefined}
                >
                  {s.on ? "Snapshot Locked" : "Approve Snapshot"}
                </Button>
              </div>
            </div>
          )}
        </Stage>
      </div>
    </section>
  );
}

function AuditDiagramTile() {
  const [ref, width] = usePictureWidth();
  const layers = ["Policy Hash", "Receipt SHA", "Stripe Intent"];
  return (
    <section className="plb-tile plb-tile--ledger">
      <p className="plb-copy">
        <b>Tamper-evident ledger.</b> Every charge traces policy version, SHA-256 receipt,
        and settled payment state.
      </p>
      <div ref={ref} className="plb-picture">
        <Stage<Beat>
          width={width}
          height={186}
          initial={BEFORE}
          poster={AFTER}
          play="once"
          script={PLAY_BEATS[3]}
          className="look-proofledger plb-stage"
        >
          {(s, rect) => {
            const to: Rect = rect("audit-root");
            const leftEdge = (r: Rect) => ({ x: r.x, y: r.y + r.height / 2 });
            const rightEdge = (r: Rect) => ({
              x: r.x + r.width,
              y: r.y + r.height / 2,
            });
            return (
              <>
                <div className="plb-nodes">
                  {layers.map((lbl, idx) => (
                    <span
                      key={lbl}
                      className="plb-node"
                      data-target={`node-${idx}`}
                    >
                      {lbl}
                    </span>
                  ))}
                </div>
                <span
                  className="plb-target"
                  data-target="audit-root"
                  data-on={s.on || undefined}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {s.on ? "6/6 Verified" : "Verify Chain"}
                  </span>
                </span>
                {to.width > 0 &&
                  layers.map((lbl, idx) => {
                    const from = rect(`node-${idx}`);
                    return from.width > 0 ? (
                      <Connector
                        key={lbl}
                        from={rightEdge(from)}
                        to={leftEdge(to)}
                        route="step"
                        show={s.on}
                      />
                    ) : null;
                  })}
              </>
            );
          }}
        </Stage>
      </div>
    </section>
  );
}

export function ProofLedgerBentoShowcase() {
  return (
    <div className="pl-bento">
      <div className="plb-grid">
        <VerificationHeroTile />
        <YieldStatTile />
        <PrivacyVaultTile />
        <AllocationTile />
        <AuditDiagramTile />
      </div>
    </div>
  );
}
