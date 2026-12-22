"use client";

import type { TimeCorrection } from "@timotime/client";
import { Badge } from "@monorise-team/ui";
import type { ReactNode } from "react";
import {
  CORRECTION_ACTION_LABELS,
  CORRECTION_STATUS_LABELS,
  CORRECTION_STATUS_TONES,
  formatCorrectionSlot,
} from "./month-helpers";

export interface CorrectionCardProps {
  correction: TimeCorrection;
  timeZone: string;
  /** Przyciski akcji (np. „Wycofaj” albo „Przyjmij” i „Odrzuć”). */
  actions?: ReactNode;
}

/** Karta pojedynczej poprawki wpisu: rodzaj zmiany, było i ma być w strefie firmy, powód i status. */
export function CorrectionCard({ correction, timeZone, actions }: CorrectionCardProps) {
  return (
    <li className="flex flex-col gap-2 rounded-control border border-border-secondary bg-bg-tertiary/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-text-primary">{CORRECTION_ACTION_LABELS[correction.action]}</span>
          <Badge tone={CORRECTION_STATUS_TONES[correction.status]} className="px-2">
            {CORRECTION_STATUS_LABELS[correction.status]}
          </Badge>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>

      <div className="flex flex-col gap-1 text-xs text-text-secondary">
        {correction.original ? (
          <p>
            <span className="font-medium text-text-primary">Było:</span>{" "}
            {formatCorrectionSlot(correction.original, timeZone)}
          </p>
        ) : null}
        {correction.proposed ? (
          <p>
            <span className="font-medium text-text-primary">Ma być:</span>{" "}
            {formatCorrectionSlot(correction.proposed, timeZone)}
          </p>
        ) : null}
        <p>
          <span className="font-medium text-text-primary">Powód:</span> {correction.reason}
        </p>
        {correction.status === "REJECTED" && correction.decisionNote ? (
          <p className="text-danger">
            <span className="font-medium">Powód odrzucenia:</span> {correction.decisionNote}
          </p>
        ) : null}
      </div>
    </li>
  );
}
