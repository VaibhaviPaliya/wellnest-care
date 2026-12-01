import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-normal rounded-md text-sm font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        care: "",
        default: "bg-primary text-primary-foreground shadow hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90",
        outline:
          "border border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground",
        secondary: "bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        care: "",
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-xs",
        lg: "h-10 rounded-md px-8",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Allow fast repeated taps (e.g. quantity + / −). Action buttons otherwise ignore a second tap within a second. */
  repeatable?: boolean;
}

/** How long an action button ignores repeat taps, so a double-tap can't send a form, order or payment twice. */
export const REPEAT_GUARD_MS = 1000;
const ACTION = /\bbtn-(primary|accent|danger|outline)\b/;

/**
 * Protection against double taps and request floods, for every button in the app:
 *  - while an onClick that returns a promise is running, the button is disabled and further taps are ignored;
 *  - action buttons (btn-primary/accent/danger/outline) and submit buttons ignore repeat taps within a second
 *    (the repeat's default action, such as submitting a form, is cancelled too).
 */
const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, repeatable = false, onClick, disabled, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    const [pending, setPending] = React.useState(false);
    const running = React.useRef(false);
    const last = React.useRef(0);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const guarded = !repeatable && (props.type === "submit" || ACTION.test(className ?? ""));
    const handle = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (running.current) { e.preventDefault(); e.stopPropagation(); return; }
      const t = Date.now();
      if (guarded && t - last.current < REPEAT_GUARD_MS) { e.preventDefault(); e.stopPropagation(); return; }
      last.current = t;
      const r = onClick?.(e) as unknown;
      if (r && typeof (r as Promise<unknown>).then === "function") {
        running.current = true;
        setPending(true);
        void (r as Promise<unknown>).catch(() => undefined).finally(() => { running.current = false; if (mounted.current) setPending(false); });
      }
    };
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} onClick={handle}
        disabled={disabled || pending} aria-busy={pending || undefined} {...props} />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
