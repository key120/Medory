import * as React from "react";

import { cn } from "@/lib/utils";

// DESIGN.md：白底输入框，聚焦时描边转 Green Accent(#00754A)；圆角 rounded-md。
const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-10 w-full rounded-md border border-black/15 bg-card px-3 py-2 text-sm text-ink tracking-tightish transition-colors placeholder:text-ink-soft focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };
