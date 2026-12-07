import { parseDate, type CalendarDate } from "@internationalized/date";
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  X,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  ComboBox,
  DateInput,
  DatePicker,
  DateSegment,
  Dialog,
  Disclosure,
  DisclosurePanel,
  FieldError,
  Group,
  Heading,
  I18nProvider,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  NumberField as AriaNumberField,
  Popover,
  Select,
  SelectValue,
  Switch,
  Tag,
  TagGroup,
  TagList,
  Text,
  TextArea,
  TextField as AriaTextField,
} from "react-aria-components";
import { UNSAFE_PortalProvider } from "react-aria";
import { useI18n } from "../i18n/public.js";

/*
 * Typed fields of the host (ADR 0040), built on unstyled accessible primitives
 * and styled with the host's tokens (style.css). The rest of the app imports this module,
 * never the primitives, so the library can change without touching the features.
 */

/** Overlays (calendar, lists) open inside the host's style scope, in its language. */
export function FieldsProvider({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  return (
    <I18nProvider locale={locale}>
      <UNSAFE_PortalProvider
        getContainer={() => document.getElementById("root") ?? document.body}
      >
        {children}
      </UNSAFE_PortalProvider>
    </I18nProvider>
  );
}

type Common = {
  label: string;
  required?: boolean | undefined;
  readOnly?: boolean | undefined;
  /** Extra text under the field, such as the source of a locked value. */
  hint?: string | undefined;
};

function FieldLabel({ label, required }: Pick<Common, "label" | "required">) {
  return (
    <Label className="typed-field-label">
      {label}
      {required && (
        <span className="typed-field-required" aria-hidden="true">
          *
        </span>
      )}
    </Label>
  );
}

function Hint({ hint }: Pick<Common, "hint">) {
  return hint ? (
    <Text slot="description" className="typed-field-hint">
      {hint}
    </Text>
  ) : null;
}

export function TextField({
  label,
  value,
  onChange,
  required,
  readOnly,
  hint,
  multiline = false,
}: Common & {
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
}) {
  return (
    <AriaTextField
      className="typed-field"
      value={value}
      onChange={onChange}
      isRequired={required === true}
      isReadOnly={readOnly === true}
      maxLength={20000}
    >
      <FieldLabel label={label} required={required} />
      {multiline ? (
        <TextArea className="typed-field-control" rows={4} />
      ) : (
        <Input className="typed-field-control" />
      )}
      <Hint hint={hint} />
      <FieldError className="typed-field-error" />
    </AriaTextField>
  );
}

/** A web address, with a button that opens it in a new tab. */
export function UrlField({
  label,
  value,
  onChange,
  required,
  readOnly,
  hint,
  invalidMessage,
  openLabel,
}: Common & {
  value: string;
  onChange: (value: string) => void;
  invalidMessage: string;
  openLabel: string;
}) {
  const valid = isWebAddress(value);
  return (
    <AriaTextField
      className="typed-field"
      type="url"
      value={value}
      onChange={onChange}
      isRequired={required === true}
      isReadOnly={readOnly === true}
      maxLength={2000}
      validate={(v) => (v && !isWebAddress(v) ? invalidMessage : null)}
    >
      <FieldLabel label={label} required={required} />
      <div className="typed-field-control typed-field-group">
        <Input />
        {valid && (
          <a
            className="typed-field-icon"
            href={value}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={openLabel}
            title={openLabel}
          >
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
      </div>
      <Hint hint={hint} />
      <FieldError className="typed-field-error" />
    </AriaTextField>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  required,
  readOnly,
  hint,
}: Common & {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <AriaNumberField
      className="typed-field"
      value={value ?? Number.NaN}
      onChange={(next) => onChange(Number.isNaN(next) ? null : next)}
      isRequired={required === true}
      isReadOnly={readOnly === true}
      formatOptions={{ maximumFractionDigits: 20, useGrouping: true }}
    >
      <FieldLabel label={label} required={required} />
      <Group className="typed-field-control typed-field-group">
        <Input />
      </Group>
      <Hint hint={hint} />
      <FieldError className="typed-field-error" />
    </AriaNumberField>
  );
}

function calendarDate(value: string | null): CalendarDate | null {
  if (!value) return null;
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

/** A calendar day stored as `YYYY-MM-DD`, typed segment by segment or picked. */
export function DateField({
  label,
  value,
  onChange,
  required,
  readOnly,
  hint,
  pickLabel,
  clearLabel,
}: Common & {
  value: string | null;
  onChange: (value: string | null) => void;
  pickLabel: string;
  clearLabel: string;
}) {
  return (
    <DatePicker
      className="typed-field"
      value={calendarDate(value)}
      onChange={(next) => onChange(next ? next.toString() : null)}
      isRequired={required === true}
      isReadOnly={readOnly === true}
      granularity="day"
    >
      <FieldLabel label={label} required={required} />
      <Group className="typed-field-control typed-field-group">
        <DateInput className="typed-field-date">
          {(segment) => (
            <DateSegment className="typed-field-segment" segment={segment} />
          )}
        </DateInput>
        {value && !readOnly && !required && (
          // A plain button: the picker's own button context would make it open the calendar.
          <button
            type="button"
            className="typed-field-icon"
            aria-label={clearLabel}
            title={clearLabel}
            onClick={() => onChange(null)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
        {!readOnly && (
          <Button className="typed-field-icon" aria-label={pickLabel}>
            <CalendarDays size={14} aria-hidden="true" />
          </Button>
        )}
      </Group>
      <Hint hint={hint} />
      <FieldError className="typed-field-error" />
      <Popover className="typed-field-popover" placement="bottom start">
        <Dialog className="typed-field-calendar-dialog">
          <Calendar className="typed-field-calendar">
            <header>
              <Button slot="previous" className="typed-field-icon">
                <ChevronLeft size={14} aria-hidden="true" />
              </Button>
              <Heading />
              <Button slot="next" className="typed-field-icon">
                <ChevronRight size={14} aria-hidden="true" />
              </Button>
            </header>
            <CalendarGrid>
              {(date) => <CalendarCell date={date} />}
            </CalendarGrid>
          </Calendar>
        </Dialog>
      </Popover>
    </DatePicker>
  );
}

/** Yes or no as a switch; an unset value reads as "not set" until switched. */
export function SwitchField({
  label,
  value,
  onChange,
  readOnly,
  hint,
  stateLabels,
}: Omit<Common, "required"> & {
  value: boolean | null;
  onChange: (value: boolean) => void;
  stateLabels: { yes: string; no: string; unset: string };
}) {
  const id = useId();
  return (
    <div className="typed-field typed-field-switch">
      <span className="typed-field-label" id={id}>
        {label}
      </span>
      <Switch
        className="typed-switch"
        aria-labelledby={id}
        isSelected={value === true}
        isReadOnly={readOnly === true}
        onChange={onChange}
      >
        <span className="typed-switch-track" aria-hidden="true">
          <span className="typed-switch-thumb" />
        </span>
        <span className="typed-switch-state">
          {value === null
            ? stateLabels.unset
            : value
              ? stateLabels.yes
              : stateLabels.no}
        </span>
      </Switch>
      {hint && <small className="typed-field-hint">{hint}</small>}
    </div>
  );
}

export type FieldOption = { id: string; label: string };
const NONE = "__none__";

/** One option among a list (single) or several (multiple). */
export function ChoiceField({
  label,
  options,
  multiple,
  value,
  onChange,
  required,
  readOnly,
  hint,
  placeholder,
  noneLabel,
}: Common & {
  options: readonly FieldOption[];
  multiple: boolean;
  value: readonly string[];
  onChange: (value: string[]) => void;
  placeholder: string;
  noneLabel: string;
}) {
  const items =
    multiple || required
      ? options
      : [{ id: NONE, label: noneLabel }, ...options];
  const known = value.filter((id) => options.some((o) => o.id === id));
  const listBox = (
    <Popover className="typed-field-popover" placement="bottom start">
      <ListBox className="typed-field-list" items={items}>
        {(option) => (
          <ListBoxItem
            id={option.id}
            textValue={option.label}
            className="typed-field-option"
          >
            <span>{option.label}</span>
            <Check size={14} aria-hidden="true" className="typed-field-check" />
          </ListBoxItem>
        )}
      </ListBox>
    </Popover>
  );
  const trigger = (
    <Button className="typed-field-control typed-field-trigger">
      <SelectValue className="typed-field-value">
        {({ selectedText, isPlaceholder, defaultChildren }) =>
          isPlaceholder ? defaultChildren : selectedText
        }
      </SelectValue>
      <ChevronDown size={14} aria-hidden="true" />
    </Button>
  );
  return multiple ? (
    <Select
      className="typed-field"
      selectionMode="multiple"
      value={known}
      onChange={(keys) => onChange(keys.map(String))}
      isRequired={required === true}
      isDisabled={readOnly === true}
      placeholder={placeholder}
    >
      <FieldLabel label={label} required={required} />
      {trigger}
      <Hint hint={hint} />
      <FieldError className="typed-field-error" />
      {listBox}
    </Select>
  ) : (
    <Select
      className="typed-field"
      value={known[0] ?? null}
      onChange={(key) =>
        onChange(key === null || key === NONE ? [] : [String(key)])
      }
      isRequired={required === true}
      isDisabled={readOnly === true}
      placeholder={placeholder}
    >
      <FieldLabel label={label} required={required} />
      {trigger}
      <Hint hint={hint} />
      <FieldError className="typed-field-error" />
      {listBox}
    </Select>
  );
}

/**
 * Objects picked by searching (relations): the chosen ones as removable tags, a search
 * field listing matches. `search` runs a few hundred milliseconds after typing stops.
 */
export function ObjectPickerField({
  label,
  multiple,
  value,
  onChange,
  search,
  required,
  readOnly,
  hint,
  texts,
}: Common & {
  multiple: boolean;
  value: readonly FieldOption[];
  onChange: (value: FieldOption[]) => void;
  search: (text: string, signal: AbortSignal) => Promise<FieldOption[]>;
  texts: {
    search: string;
    noMatch: string;
    remove: (name: string) => string;
    failed: string;
  };
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<FieldOption[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (readOnly) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search(query, controller.signal).then(
        (found) => {
          setFailed(false);
          setItems(found);
        },
        () => {
          if (!controller.signal.aborted) setFailed(true);
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, search, readOnly]);
  const chosen = new Set(value.map((v) => v.id));
  const choices = items.filter((item) => !chosen.has(item.id));
  return (
    <div className="typed-field typed-field-picker">
      <ComboBox
        className="typed-field-combo"
        items={choices}
        inputValue={query}
        onInputChange={setQuery}
        value={null}
        onChange={(key) => {
          const item = items.find((i) => i.id === key);
          if (!item) return;
          onChange(multiple ? [...value, item] : [item]);
          setQuery("");
        }}
        menuTrigger="focus"
        allowsEmptyCollection
        isReadOnly={readOnly === true}
        isRequired={required === true && value.length === 0}
      >
        <FieldLabel label={label} required={required} />
        {!readOnly && (
          // One search field: it adds (multiple) or replaces (single) the object.
          <Group className="typed-field-control typed-field-group">
            <Input placeholder={texts.search} />
            <Button className="typed-field-icon" aria-label={texts.search}>
              <ChevronDown size={14} aria-hidden="true" />
            </Button>
          </Group>
        )}
        <Hint hint={failed ? texts.failed : hint} />
        <FieldError className="typed-field-error" />
        <Popover className="typed-field-popover" placement="bottom start">
          <ListBox
            className="typed-field-list"
            renderEmptyState={() => (
              <p className="typed-field-empty">{texts.noMatch}</p>
            )}
          >
            {(item: FieldOption) => (
              <ListBoxItem
                id={item.id}
                textValue={item.label}
                className="typed-field-option"
              >
                {item.label}
              </ListBoxItem>
            )}
          </ListBox>
        </Popover>
      </ComboBox>
      {value.length > 0 && (
        <TagGroup
          className="typed-field-tags"
          aria-label={label}
          {...(readOnly
            ? {}
            : {
                onRemove: (keys: Set<string | number>) =>
                  onChange(value.filter((v) => !keys.has(v.id))),
              })}
        >
          <TagList items={value}>
            {(item) => (
              <Tag
                id={item.id}
                textValue={item.label}
                className="typed-field-tag"
              >
                {item.label}
                {!readOnly && (
                  <Button
                    slot="remove"
                    className="typed-field-tag-remove"
                    aria-label={texts.remove(item.label)}
                  >
                    <X size={12} aria-hidden="true" />
                  </Button>
                )}
              </Tag>
            )}
          </TagList>
        </TagGroup>
      )}
    </div>
  );
}

/** A collapsible section of fields: open by default, the count shown when closed. */
export function FieldSection({
  title,
  count,
  defaultExpanded = true,
  children,
}: {
  title: string;
  count?: number;
  defaultExpanded?: boolean;
  children: ReactNode;
}) {
  return (
    <Disclosure className="field-section" defaultExpanded={defaultExpanded}>
      <Heading level={3} className="field-section-heading">
        <Button slot="trigger" className="field-section-trigger">
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="field-section-chevron"
          />
          <span>{title}</span>
          {count !== undefined && <small>{count}</small>}
        </Button>
      </Heading>
      <DisclosurePanel className="field-section-panel">
        <div className="field-section-body">{children}</div>
      </DisclosurePanel>
    </Disclosure>
  );
}

function isWebAddress(value: string): boolean {
  return /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value);
}
