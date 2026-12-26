import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Code,
  Heading1,
  List,
  ListChecks,
  Mic,
  Plus,
  Quote,
  Sparkles,
  Type,
  Users,
} from "lucide-react";
import { useRef } from "react";
import { Button } from "../../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import type { EditorCommandId } from "../docs/editor-commands";

export type NoteToolbarCommand = Extract<
  EditorCommandId,
  "text" | "heading-1" | "todo-list" | "bulleted-list" | "quote" | "code-block"
>;

export type NoteToolbarLabels = {
  toolbar: string;
  voice: string;
  meeting: string;
  block: string;
  capture: string;
  write: string;
  voiceRecording: string;
  meetingRecording: string;
  text: string;
  heading: string;
  todo: string;
  list: string;
  quote: string;
  code: string;
  justType: string;
  hint: string;
  formalize: string;
};

export const DEFAULT_NOTE_TOOLBAR_LABELS: NoteToolbarLabels = {
  toolbar: "Note tools",
  voice: "Voice",
  meeting: "Meeting",
  block: "Block",
  capture: "Capture",
  write: "Write",
  voiceRecording: "Voice recording",
  meetingRecording: "Meeting recording",
  text: "Text",
  heading: "Heading",
  todo: "To-do",
  list: "List",
  quote: "Quote",
  code: "Code block",
  justType: "just type",
  hint: "Same list when you type / on an empty line.",
  formalize: "Formalize",
};

export type NoteToolbarProps = {
  /** Starting a recording. Left out where the device cannot record, and the buttons with it. */
  capture?: { onVoice(): void; onMeeting(): void } | undefined;
  /** `newBlock` puts the command on a new line instead of converting the current one. */
  onCommand(command: NoteToolbarCommand, options?: { newBlock: boolean }): void;
  /** Note AI. Left out where the host has no AI surface. */
  formalize?: { onClick(): void; disabled: boolean; active?: boolean } | undefined;
  disabled?: boolean;
  labels?: Partial<NoteToolbarLabels>;
};

const styles = stylex.create({
  bar: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    gap: "2px",
    minWidth: 0,
    overflowX: "auto",
    padding: "4px",
  },
  divider: {
    backgroundColor: v5.line,
    flex: "0 0 auto",
    height: "16px",
    margin: "0 4px",
    width: "1px",
  },
  spacer: { flex: "1 1 auto" },
});

const WRITE: readonly {
  command: NoteToolbarCommand;
  label: "text" | "heading" | "todo" | "list" | "quote" | "code";
  icon: typeof Type;
  syntax?: string;
}[] = [
  { command: "text", label: "text", icon: Type },
  { command: "heading-1", label: "heading", icon: Heading1, syntax: "/h" },
  { command: "todo-list", label: "todo", icon: ListChecks, syntax: "/todo" },
  { command: "bulleted-list", label: "list", icon: List, syntax: "/list" },
  { command: "quote", label: "quote", icon: Quote, syntax: "/quote" },
  { command: "code-block", label: "code", icon: Code, syntax: "/code" },
];

/** The four block kinds that have their own button; the rest live behind `+ Block`. */
const PINNED = WRITE.slice(0, 4);

export function NoteToolbar({
  capture,
  onCommand,
  formalize,
  disabled = false,
  labels: overrides,
}: NoteToolbarProps) {
  const labels = { ...DEFAULT_NOTE_TOOLBAR_LABELS, ...overrides };
  // A chosen entry moves the focus into the note; only a dismissed menu returns it to its button.
  const chose = useRef(false);
  const choose = (run: () => void) => () => {
    chose.current = true;
    run();
  };
  return (
    <div role="toolbar" aria-label={labels.toolbar} {...stylex.props(styles.bar)}>
      {capture === undefined ? null : (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={capture.onVoice}
          >
            <Mic size={14} />
            {labels.voice}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={capture.onMeeting}
          >
            <Users size={14} />
            {labels.meeting}
          </Button>
          <span aria-hidden="true" {...stylex.props(styles.divider)} />
        </>
      )}
      {PINNED.map(({ command, label, icon: Icon }) => (
        <Button
          key={command}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={labels[label]}
          title={labels[label]}
          disabled={disabled}
          // The caret is where the command applies: the button must not take it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onCommand(command)}
        >
          <Icon size={14} />
        </Button>
      ))}
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) chose.current = false;
        }}
      >
        <DropdownMenuTrigger
          disabled={disabled}
          render={<Button type="button" variant="ghost" size="sm" />}
        >
          <Plus size={14} />
          {labels.block}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" finalFocus={() => !chose.current}>
          {capture === undefined ? null : (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel>{labels.capture}</DropdownMenuLabel>
                <DropdownMenuItem onClick={choose(capture.onVoice)}>
                  <Mic size={14} />
                  {labels.voiceRecording}
                  <DropdownMenuShortcut>/voice</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={choose(capture.onMeeting)}>
                  <Users size={14} />
                  {labels.meetingRecording}
                  <DropdownMenuShortcut>/meeting</DropdownMenuShortcut>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuGroup>
            <DropdownMenuLabel>{labels.write}</DropdownMenuLabel>
            {WRITE.map(({ command, label, icon: Icon, syntax }) => (
              <DropdownMenuItem
                key={command}
                onClick={choose(() => onCommand(command, { newBlock: true }))}
              >
                <Icon size={14} />
                {labels[label]}
                <DropdownMenuShortcut>{syntax ?? labels.justType}</DropdownMenuShortcut>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{labels.hint}</DropdownMenuLabel>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span {...stylex.props(styles.spacer)} />
      {formalize === undefined ? null : (
        <Button
          type="button"
          variant={formalize.active ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={formalize.active ?? false}
          disabled={formalize.disabled}
          onClick={formalize.onClick}
        >
          <Sparkles size={14} />
          {labels.formalize}
        </Button>
      )}
    </div>
  );
}
