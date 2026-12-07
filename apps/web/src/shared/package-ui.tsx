import type { ReactNode } from "react";

/** Host styles end here; the package keeps its own stylesheet and controls. */
export function PackageMount({
  children,
  fill = true,
}: {
  children: ReactNode;
  fill?: boolean;
}) {
  return (
    <div data-scalengi-package="" style={fill ? { height: "100%" } : undefined}>
      {children}
    </div>
  );
}

/** A business extension owns only the UI it supplies inside a package slot. */
export function HostSlot({ children }: { children: ReactNode }) {
  return <div data-scalengi-ui="">{children}</div>;
}
