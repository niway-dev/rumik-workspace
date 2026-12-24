import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { isPlainEscape } from "@rumik/web-ui";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const MOTION = "@media (prefers-reduced-motion: reduce)";
const focusRing = { default: "none", ":focus-visible": `2px solid ${v5Accent.acc}` } as const;

const s = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: v5.fontUi,
    fontSize: "13px",
    lineHeight: 1.4,
    paddingBlock: "24px 26px",
    paddingInline: "28px",
    textAlign: "left",
    width: "100%",
  },
  head: { alignItems: "center", display: "flex", gap: "24px" },
  headText: { display: "flex", flex: 1, flexDirection: "column", gap: "3px" },
  title: {
    fontSize: "16px",
    fontWeight: 600,
    letterSpacing: "-.01em",
    margin: 0,
  },
  note: { color: v5.ink2, fontSize: "12.5px", lineHeight: 1.5, margin: 0 },
  noteDanger: { color: v5.danger },
  footer: { marginTop: "14px" },
  bodyDim: { opacity: 0.45 },
  body: { transitionDuration: { default: ".14s", [MOTION]: "0s" }, transitionProperty: "opacity" },
  group: { display: "flex", flexDirection: "column" },
  cap: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    fontWeight: 400,
    letterSpacing: ".08em",
    margin: 0,
    paddingBlock: "22px 9px",
    textTransform: "uppercase",
  },
  row: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    gap: "24px",
    minHeight: "60px",
    paddingBlock: "12px",
  },
  rowTop: { alignItems: "flex-start" },
  rowText: { display: "flex", flex: 1, flexDirection: "column", gap: "2px", minWidth: 0 },
  rowLabel: { fontWeight: 500 },
  rowStack: { gap: "4px" },
  control: { alignItems: "center", display: "flex", flex: "none", gap: "6px" },
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "5px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    flex: "none",
    fontSize: "12px",
    gap: "5px",
    height: "24px",
    lineHeight: 1.4,
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  icon: {
    display: "block",
    fill: "none",
    flex: "none",
    stroke: "currentColor",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    strokeWidth: 1.5,
  },
  sw: {
    backgroundColor: { default: v5.chip, '[aria-checked="true"]': v5Accent.acc },
    borderColor: { default: v5.line2, '[aria-checked="true"]': v5Accent.acc },
    borderRadius: "9px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: { default: "pointer", ":disabled": "not-allowed", '[aria-disabled="true"]': "default" },
    flex: "none",
    height: "18px",
    margin: 0,
    opacity: { default: 1, ":disabled": 0.42 },
    outline: focusRing,
    outlineOffset: "1px",
    padding: 0,
    position: "relative",
    transitionDuration: { default: ".14s", [MOTION]: "0s" },
    transitionProperty: "background-color, border-color",
    width: "30px",
    "::before": { content: '""', inset: "-6px", position: "absolute" },
    "::after": {
      backgroundColor: { default: v5.ink3, '[aria-checked="true"]': v5.bg },
      borderRadius: "50%",
      content: '""',
      height: "12px",
      left: { default: "2px", '[aria-checked="true"]': "14px" },
      position: "absolute",
      top: "2px",
      transitionDuration: { default: ".14s", [MOTION]: "0s" },
      transitionProperty: "left, background-color",
      width: "12px",
    },
  },
  btn: {
    alignItems: "center",
    backgroundColor: {
      default: "transparent",
      ":hover": v5.hov,
      '[aria-disabled="true"]:hover': "transparent",
    },
    borderColor: { default: v5.line2, '[aria-disabled="true"]': v5.line },
    borderRadius: "7px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: { default: v5.ink, '[aria-disabled="true"]': v5.ink3 },
    cursor: { default: "pointer", '[aria-disabled="true"]': "default" },
    display: "inline-flex",
    flex: "none",
    fontFamily: "inherit",
    fontSize: "12.5px",
    fontWeight: 500,
    gap: "7px",
    height: "30px",
    justifyContent: "center",
    margin: 0,
    minWidth: "32px",
    outline: focusRing,
    outlineOffset: "1px",
    paddingInline: "10px",
    position: "relative",
    whiteSpace: "nowrap",
  },
  btnSolid: {
    backgroundColor: { default: v5.cta, ":hover": v5.cta },
    borderColor: "transparent",
    color: v5.ctaInk,
    opacity: { default: 1, ":hover": 0.9 },
  },
  select: { flex: "none", position: "relative" },
  selectBtn: { justifyContent: "space-between", width: "190px" },
  pop: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    fontSize: "13px",
    gap: "1px",
    lineHeight: 1.4,
    margin: 0,
    outline: "none",
    padding: "5px",
    position: "absolute",
    right: 0,
    top: "36px",
    width: "190px",
    zIndex: 20,
  },
  opt: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    boxSizing: "border-box",
    cursor: "pointer",
    display: "flex",
    gap: "10px",
    height: "30px",
    paddingInline: "8px",
  },
  optActive: {
    backgroundColor: v5.hov,
    outline: `2px solid ${v5Accent.acc}`,
    outlineOffset: "-2px",
  },
  optCheck: { marginInlineStart: "auto" },
  table: {
    borderCollapse: "collapse",
    color: v5.ink2,
    fontSize: "12.5px",
    marginBlock: "5.5px -2.5px",
    tableLayout: "fixed",
  },
  th: {
    color: v5.ink3,
    fontSize: "12px",
    fontWeight: 500,
    paddingBlock: "2.5px",
    paddingInline: 0,
    textAlign: "left",
  },
  td: { paddingBlock: "2.5px", paddingInline: 0, textAlign: "left" },
  tdName: { color: v5.ink, fontWeight: 400 },
  colA: { width: "104px" },
  colB: { width: "96px" },
  progress: {
    appearance: "none",
    backgroundColor: v5.line2,
    borderRadius: "2px",
    borderWidth: 0,
    display: "block",
    height: "4px",
    marginBlock: "6px 2px",
    overflow: "hidden",
    width: "100%",
    "::-webkit-progress-bar": { backgroundColor: v5.line2 },
    "::-webkit-progress-value": { backgroundColor: v5.ink },
    "::-moz-progress-bar": { backgroundColor: v5.ink },
  },
  asideRow: { minHeight: 0, paddingBottom: "4px" },
  notice: {
    alignItems: "stretch",
    flexDirection: "column",
    gap: "6px",
    minHeight: 0,
    paddingBlock: "12px 4px",
  },
  noticeTitle: { fontSize: "12.5px", fontWeight: 600, margin: 0 },
  noticeButtons: { display: "flex", gap: "6px", marginTop: "4px" },
});

export function Panel({
  title,
  description,
  control,
  dim,
  footer,
  children,
}: {
  title: string;
  description: string;
  control: ReactNode;
  dim: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section {...stylex.props(s.card)}>
      <div {...stylex.props(s.head)}>
        <div {...stylex.props(s.headText)}>
          <h2 {...stylex.props(s.title)}>{title}</h2>
          <Note>{description}</Note>
        </div>
        {control}
      </div>
      <div {...stylex.props(s.body, dim && s.bodyDim)}>{children}</div>
      {footer}
    </section>
  );
}

export function Icon({ path, size = 12 }: { path: string; size?: number }) {
  return (
    <svg
      {...stylex.props(s.icon)}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

const CHECK = "m3.5 8.5 3 3 6-7";
const CHEVRON = "m4 6 4 4 4-4";

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" {...stylex.props(s.footer)}>
      <Note danger>{children}</Note>
    </div>
  );
}

export function Note({ children, danger }: { children: ReactNode; danger?: boolean }) {
  return <p {...stylex.props(s.note, danger && s.noteDanger)}>{children}</p>;
}

export function Chip({ children }: { children: ReactNode }) {
  return (
    <span {...stylex.props(s.chip)}>
      <Icon path={CHECK} />
      {children}
    </span>
  );
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section {...stylex.props(s.group)}>
      <h3 {...stylex.props(s.cap)}>{title}</h3>
      {children}
    </section>
  );
}

export function Row({
  title,
  top,
  children,
  control,
}: {
  title: ReactNode;
  /** The label column grows tall (the limits table), so the control stays on the first line. */
  top?: boolean;
  children?: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div {...stylex.props(s.row, top && s.rowTop)}>
      <div {...stylex.props(s.rowText)}>
        <span {...stylex.props(s.rowLabel)}>{title}</span>
        {children}
      </div>
      {control === undefined ? null : <div {...stylex.props(s.control)}>{control}</div>}
    </div>
  );
}

/** A divided block that holds extra notes or a notice under a row. */
export function Aside({ children, control }: { children: ReactNode; control?: ReactNode }) {
  return (
    <div {...stylex.props(s.row, s.asideRow)}>
      <div {...stylex.props(s.rowText, s.rowStack)}>{children}</div>
      {control === undefined ? null : <div {...stylex.props(s.control)}>{control}</div>}
    </div>
  );
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="note" {...stylex.props(s.row, s.notice)}>
      <p {...stylex.props(s.noticeTitle)}>{title}</p>
      {children}
    </div>
  );
}

export function NoticeButtons({ children }: { children: ReactNode }) {
  return <div {...stylex.props(s.noticeButtons)}>{children}</div>;
}

/**
 * A real switch. `disabled` is for what cannot change here (unsupported system): it dims like the
 * board. `blocked` is for what is waiting on something else (dictation off, a write in flight): it
 * keeps the look, stays focusable and ignores the activation.
 */
export function Switch({
  label,
  checked,
  onToggle,
  disabled = false,
  blocked = false,
}: {
  label: string;
  checked: boolean;
  onToggle(next: boolean): void;
  disabled?: boolean;
  blocked?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      aria-disabled={blocked || undefined}
      disabled={disabled}
      onClick={() => {
        if (!blocked) onToggle(!checked);
      }}
      {...stylex.props(s.sw)}
    />
  );
}

export function Button({
  children,
  solid,
  blocked,
  onClick,
  label,
}: {
  children: ReactNode;
  solid?: boolean;
  blocked?: boolean;
  onClick(): void;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={blocked || undefined}
      onClick={() => {
        if (!blocked) onClick();
      }}
      {...stylex.props(s.btn, solid && s.btnSolid)}
    >
      {children}
    </button>
  );
}

export function Progress({ label, value, max }: { label: string; value?: number; max?: number }) {
  return <progress aria-label={label} value={value} max={max} {...stylex.props(s.progress)} />;
}

export function LimitsTable({
  headers,
  rows,
}: {
  headers: [string, string];
  rows: { name: string; warn: string; stop: string }[];
}) {
  return (
    <table {...stylex.props(s.table)}>
      <colgroup>
        <col {...stylex.props(s.colA)} />
        <col {...stylex.props(s.colB)} />
        <col />
      </colgroup>
      <thead>
        <tr>
          <td {...stylex.props(s.td)} />
          <th scope="col" {...stylex.props(s.th)}>
            {headers[0]}
          </th>
          <th scope="col" {...stylex.props(s.th)}>
            {headers[1]}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name}>
            <th scope="row" {...stylex.props(s.td, s.tdName)}>
              {row.name}
            </th>
            <td {...stylex.props(s.td)}>{row.warn}</td>
            <td {...stylex.props(s.td)}>{row.stop}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The board's "Keep saved audio" picker: a button that opens a listbox. Opening, moving, choosing
 * and closing all work from the keyboard (Arrow keys, Home, End, Enter, Space, Escape, Tab).
 */
export function ListSelect<T extends string>({
  label,
  value,
  options,
  blocked,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  blocked: boolean;
  onChange(next: T): void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root: Ref<HTMLDivElement> = useRef(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = options.find((option) => option.value === value) ?? options[0];

  useEffect(() => {
    if (blocked) setOpen(false);
  }, [blocked]);

  useEffect(() => {
    if (!open) return;
    list.current?.focus();
    const away = (event: MouseEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const show = () => {
    if (blocked) return;
    setActive(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (index: number) => {
    const next = options[index];
    if (next !== undefined && next.value !== value) onChange(next.value);
    close(true);
  };

  const onListKey = (event: KeyboardEvent) => {
    const last = options.length - 1;
    const move = (index: number) => {
      event.preventDefault();
      setActive(Math.max(0, Math.min(last, index)));
    };
    switch (event.key) {
      case "ArrowDown":
        return move(active + 1);
      case "ArrowUp":
        return move(active - 1);
      case "Home":
        return move(0);
      case "End":
        return move(last);
      case "Enter":
      case " ":
        event.preventDefault();
        return pick(active);
      case "Escape":
        if (!isPlainEscape(event)) return;
        event.preventDefault();
        return close(true);
      case "Tab":
        return close(false);
    }
  };

  return (
    <div ref={root} {...stylex.props(s.select)}>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        aria-disabled={blocked || undefined}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            show();
          }
        }}
        {...stylex.props(s.btn, s.selectBtn)}
      >
        {current?.label}
        <Icon path={CHEVRON} />
      </button>
      {open ? (
        <div
          ref={list}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-${active}`}
          onKeyDown={onListKey}
          {...stylex.props(s.pop)}
        >
          {options.map((option, index) => {
            const selected = option.value === value;
            return (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the listbox takes the keys.
              <div
                key={option.value}
                id={`${id}-${index}`}
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(index)}
                {...stylex.props(s.opt, index === active && s.optActive)}
              >
                {option.label}
                {selected ? (
                  <span {...stylex.props(s.optCheck)}>
                    <Icon path={CHECK} size={13} />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
