import { useRef, useState } from "react";
import { Send, Smile, AtSign } from "lucide-react";
import { Button, ErrorNotice } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
export function Composer({
  submit,
  placeholder,
  compact = false,
  autoFocus = false,
}: {
  submit: (id: string, content: string) => Promise<void>;
  placeholder?: string;
  /** Canvas bubble: shorter field, no emoji or mention shortcuts. */
  compact?: boolean;
  autoFocus?: boolean;
}) {
  const [content, setContent] = useState("");
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const attempt = useRef<{ id: string; content: string } | undefined>(
    undefined,
  );
  const area = useRef<HTMLTextAreaElement>(null);
  async function send() {
    if (busy || !content.trim()) return;
    setBusy(true);
    setError(null);
    const text = content.trim();
    if (attempt.current?.content !== text)
      attempt.current = { id: crypto.randomUUID(), content: text };
    try {
      await submit(attempt.current.id, text);
      setContent("");
      attempt.current = undefined;
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={`feedback-composer${compact ? " is-compact" : ""}`}>
      <textarea
        ref={area}
        autoFocus={autoFocus}
        value={content}
        maxLength={5000}
        aria-label={placeholder ?? t("feedback.composer.placeholder")}
        placeholder={placeholder ?? t("feedback.composer.placeholder")}
        disabled={busy}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="feedback-compose-actions">
        <div>
          {!compact && (
            <>
              <Button
                title={t("feedback.composer.emoji")}
                aria-label={t("feedback.composer.emoji")}
                onClick={() => {
                  setContent((v) => v + " 🙂");
                  area.current?.focus();
                }}
              >
                <Smile size={15} />
              </Button>
              <Button
                title={t("feedback.composer.mention")}
                aria-label={t("feedback.composer.mention")}
                onClick={() => {
                  setContent((v) => v + " @");
                  area.current?.focus();
                }}
              >
                <AtSign size={15} />
              </Button>
            </>
          )}
          <small>{content.length}/5000</small>
        </div>
        <Button
          className="primary"
          disabled={busy || !content.trim()}
          onClick={() => void send()}
          aria-label={t("feedback.composer.send")}
        >
          <Send size={15} />
          {busy
            ? t("feedback.composer.sending")
            : t("feedback.composer.sendShort")}
        </Button>
      </div>
      {error != null && <ErrorNotice error={error} />}
    </div>
  );
}
