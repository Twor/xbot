import type * as React from "react";
import { cn } from "@/lib/utils";

export function Label({
  className,
  ...props
}: React.ComponentProps<"label">) {
  return (
    <label
      data-slot="label"
      className={cn(
        "text-xs font-medium tracking-wide text-muted-foreground select-none",
        className,
      )}
      {...props}
    />
  );
}
