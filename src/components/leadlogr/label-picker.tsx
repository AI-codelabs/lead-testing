import { useState } from "react";
import { Check } from "lucide-react";
import { LABEL_STYLES, LEAD_LABELS, type LeadLabel } from "@/components/leadlogr/lead-types";

/**
 * The label control shared by the pipeline card and the CRM row.
 *
 * Pointer events stop here so a click changes the label instead of dragging
 * the card or opening the lead.
 */
export function LabelPicker({
  label,
  onChange,
}: {
  label: LeadLabel;
  onChange: (label: LeadLabel) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="relative inline-block"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => setOpen((cur) => !cur)}
        className={`text-[10px] font-medium px-2 py-1 rounded ring-1 transition-colors ${LABEL_STYLES[label]}`}
      >
        {label}
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 cursor-default"
          />
          <div className="absolute left-0 top-full mt-1 z-50 bg-popover text-popover-foreground rounded-md ring-1 ring-border shadow-lg p-1.5 w-40">
            {LEAD_LABELS.map((lab) => (
              <button
                key={lab}
                type="button"
                onClick={() => {
                  onChange(lab);
                  setOpen(false);
                }}
                className="w-full flex items-center justify-between px-2 py-1.5 text-xs rounded hover:bg-muted"
              >
                <span>{lab}</span>
                {label === lab && <Check className="size-3 text-foreground" />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
