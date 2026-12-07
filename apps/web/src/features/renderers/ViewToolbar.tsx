import { createContext, useContext, type ReactNode } from "react";

type ViewToolbarProps = {
  title: string;
  icon: ReactNode;
  children?: ReactNode;
  className?: string;
};

type ViewToolbarExtensionProviderProps = {
  children: ReactNode;
  action?: ReactNode;
  mode?: "bar" | "floating";
  /** False when the host already names the view in its own header. */
  showTitle?: boolean;
};

const ViewToolbarExtensionContext = createContext<{
  action?: ReactNode;
  mode: "bar" | "floating";
  showTitle: boolean;
}>({ mode: "bar", showTitle: true });

/** Adds a shell-owned action to every renderer toolbar without coupling renderers to the shell. */
export function ViewToolbarExtensionProvider({
  children,
  action,
  mode = "bar",
  showTitle = true,
}: ViewToolbarExtensionProviderProps) {
  return (
    <ViewToolbarExtensionContext.Provider value={{ action, mode, showTitle }}>
      {children}
    </ViewToolbarExtensionContext.Provider>
  );
}

/** Shared compact toolbar for every renderer: identity, legend, filters and actions. */
export function ViewToolbar({
  title,
  icon,
  children,
  className = "",
}: ViewToolbarProps) {
  const {
    action: extensionAction,
    mode,
    showTitle,
  } = useContext(ViewToolbarExtensionContext);
  return (
    <header
      className={`common-view-toolbar ${mode === "floating" ? "is-floating" : ""} ${className}`.trim()}
    >
      {showTitle && (
        <div className="common-view-toolbar-title">
          <span>{icon}</span>
          <strong>{title}</strong>
        </div>
      )}
      <div className="common-view-toolbar-content">{children}</div>
      {extensionAction && (
        <div className="common-view-toolbar-extension" data-export-exclude>
          {extensionAction}
        </div>
      )}
    </header>
  );
}
