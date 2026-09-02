import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

import { cn } from "@/lib/utils";

// Provider 由 AppShell 在最外层挂一次（Radix 要求 Tooltip 必有 Provider 祖先，
// 缺了会直接抛错），组件本身保持 popover.tsx 的薄封装写法。
const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 8, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      // 与 popover / dropdown 同一套浮层配方（bg-card + border-black/10 + shadow-soft），
      // 只把内边距收成气泡尺寸。z 比它们再高一层：气泡可能与自身触发的弹层并存。
      className={cn(
        "z-[70] rounded-card border border-black/10 bg-card px-2 py-1 text-xs text-ink shadow-soft",
        className
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
