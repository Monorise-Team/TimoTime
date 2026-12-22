"use client";

import { Banner, Button, Dialog, TextArea } from "@monorise-team/ui";
import { useId, type FormEvent } from "react";

export interface ReasonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  label: string;
  placeholder: string;
  confirmLabel: string;
  confirmVariant?: "primary" | "danger";
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  banner: string | null;
  submitting: boolean;
  submittingLabel: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/** Okno z wymaganym powodem (do 500 znaków), które zostaje otwarte przy błędzie z API. */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  placeholder,
  confirmLabel,
  confirmVariant = "primary",
  value,
  onChange,
  error,
  banner,
  submitting,
  submittingLabel,
  onSubmit,
}: ReasonDialogProps) {
  const formId = useId();

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
      title={title}
      description={description}
      className="max-w-md"
      footer={
        <>
          <Button variant="outline" size="md" onClick={() => onOpenChange(false)} disabled={submitting}>
            Anuluj
          </Button>
          <Button type="submit" form={formId} variant={confirmVariant} size="md" disabled={submitting}>
            {submitting ? submittingLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
        {banner ? <Banner tone="danger" message={banner} /> : null}
        <TextArea
          label={label}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          maxLength={500}
          rows={3}
          hint={`${value.length}/500`}
          error={error}
          disabled={submitting}
          required
          autoFocus
        />
      </form>
    </Dialog>
  );
}
