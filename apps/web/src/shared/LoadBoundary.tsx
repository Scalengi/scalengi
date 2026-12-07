import { Component, type ReactNode } from "react";
import { Button } from "./ui.js";
import { useI18n } from "./i18n/public.js";

/**
 * Catches a screen that failed to load or render: a deferred module
 * answered 503, a network cut, a rendering error. The shell around it stays; the
 * screen says what happened and offers a reload, since React keeps a failed lazy
 * import for the whole session. It resets when `route` changes, without remounting
 * the screens it holds (a key would break seamless diagram transitions).
 */
export class LoadBoundary extends Component<
  { route?: string; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidUpdate(previous: { route?: string }) {
    if (this.state.failed && previous.route !== this.props.route)
      this.setState({ failed: false });
  }
  override render() {
    return this.state.failed ? <ScreenUnavailable /> : this.props.children;
  }
}

function ScreenUnavailable() {
  const { t } = useI18n();
  return (
    <div role="alert" className="notice error">
      {t("errors.screenUnavailable")}
      <Button autoFocus onClick={() => location.reload()}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
