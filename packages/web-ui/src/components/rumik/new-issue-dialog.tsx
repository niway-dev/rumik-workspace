import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { ChevronRight, Ellipsis, Maximize2, Minimize2, X } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";
import { currentOs, matchesShortcut, shortcutKeys } from "../../lib/shortcuts";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "../ui/dialog";
import { Switch } from "../ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Avatar } from "./avatar";
import { ChipPicker, type ChipOption } from "./chip-picker";
import { Keys } from "./command-menu";
import { projectOption, type PeekProjectRow } from "./issue-peek/peek-options";
import {
  ComposerDescriptionEditor,
  type ComposerDescriptionHandle,
} from "./composer-description-editor";
import { DiscardConfirm } from "./discard-confirm";
import { AttachFileButton, type DescriptionImages } from "./description-images";
import { PriorityIcon, priorityName, type Priority } from "./priority-icon";
import { StatusGlyph, type StatusCategory } from "./status-glyph";

const styles = stylex.create({
  content: {
    gap: 0,
    maxWidth: { default: "calc(100% - 2rem)", "@media (min-width: 640px)": "640px" },
    padding: 0,
  },
  expanded: {
    maxWidth: { default: "calc(100% - 2rem)", "@media (min-width: 640px)": "880px" },
  },
  header: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    paddingBlock: "12px 4px",
    paddingInline: "16px 10px",
  },
  crumbs: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flex: "1 1 auto",
    fontSize: typeScale.label,
    fontWeight: 500,
    gap: "4px",
    margin: 0,
    minWidth: 0,
  },
  teamKey: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    lineHeight: "18px",
    paddingInline: "6px",
  },
  crumbIcon: { color: v5.ink3, flexShrink: 0 },
  headerActions: { display: "flex", gap: "2px" },
  form: { display: "flex", flexDirection: "column" },
  fields: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingBlock: "8px 12px",
    paddingInline: "16px",
  },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "19px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
    lineHeight: "28px",
    outline: "none",
    padding: 0,
    width: "100%",
    "::placeholder": { color: v5.ink3 },
  },
  descriptionSlot: {
    color: v5.ink,
    maxHeight: "45vh",
    minHeight: "120px",
    overflowY: "auto",
  },
  expandedSlot: { maxHeight: "60vh", minHeight: "min(320px, 60vh)" },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    paddingBlock: "0 12px",
    paddingInline: "16px",
  },
  overflow: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    height: "26px",
    justifyContent: "center",
    width: "28px",
  },
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0, paddingInline: "16px" },
  parent: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.label,
    gap: "8px",
    minWidth: 0,
    paddingBlock: "0 8px",
    paddingInline: "16px",
  },
  parentTitle: {
    color: v5.ink,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    gap: "12px",
    paddingBlock: "10px",
    paddingInline: "12px 16px",
  },
  footerStart: { alignItems: "center", display: "flex", flex: "1 1 auto", gap: "12px" },
  toggle: {
    alignItems: "center",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    fontSize: typeScale.label,
    gap: "8px",
    userSelect: "none",
  },
  switch: { padding: 0 },
  submitKeys: { marginInlineStart: "8px", opacity: 0.8 },
  dot: { borderRadius: "50%", display: "inline-block", height: "8px", width: "8px" },
});

/** What the dialog reads of a team's status, label and member rows. */
export type NewIssueStatus = { id: string; name: string; category?: StatusCategory };
export type NewIssueLabel = { id: string; name: string; color?: string };
export type NewIssueMember = { memberId: string; displayName: string; status: string };
export type NewIssueProject = PeekProjectRow;
/** The team's current sprint, offered as a chip the issue starts in. */
export type NewIssueSprint = { id: string; label: string };
/** The issue a new sub-issue belongs to, shown in the dialog and sent as `parentIssueId`. */
export type NewIssueParent = { id: string; key: string; title: string };

export type NewIssueValues = {
  operationId: string;
  issueId: string;
  title: string;
  statusId: string;
  priority: Priority;
  assigneeMemberId: string | null;
  labelIds: string[];
  /** The chosen project; null when none (always present, also when no project chip is shown). */
  projectId: string | null;
  /** The chosen sprint; null when none (always present, also when no sprint chip is shown). */
  sprintId: string | null;
  /** The parent issue of a sub-issue, or null for a top-level issue. */
  parentIssueId: string | null;
  /**
   * The description as ProseMirror JSON text, the form `createIssue` and a draft op take; null
   * while it is blank (always present).
   */
  descriptionJson: string | null;
};

/**
 * What a private draft carries of a description (`appendChangesetOp` refuses more). A longer one
 * needs a live create; the dialog says so instead of letting the draft fail.
 */
export const MAX_DRAFT_DESCRIPTION_BYTES = 65_536;

/** What the dialog needs of an app that can upload images and files. */
export type NewIssueImageUploads = {
  /** Uploads one file against the issue id the dialog minted; resolves to the attachment id. */
  upload(file: File, issueId: string, onProgress?: (fraction: number) => void): Promise<string>;
  /** There is no connection: images cannot be added, and a description holding one is not sent. */
  offline: boolean;
};

export type NewIssueInitialValues = {
  title?: string;
  description?: unknown;
  priority?: Priority;
};

export type NewIssueDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  teamName: string;
  /** The team's key for the breadcrumb (`RMK`); the team name stands in when it is left out. */
  teamKey?: string;
  statuses: NewIssueStatus[];
  /** The status the dialog opens on. */
  initialStatusId: string;
  /** The member the issue starts assigned to; omitted leaves it unassigned. */
  initialAssigneeMemberId?: string;
  labels: NewIssueLabel[];
  members: NewIssueMember[];
  /** The team's projects; the dialog shows a Project chip only when this is non-empty. */
  projects?: NewIssueProject[];
  /**
   * The team's current sprint: the dialog opens with the issue in it, as a Sprint chip the person
   * can switch to No sprint. Leave it out where the team has no current sprint.
   */
  sprint?: NewIssueSprint;
  /** The issue this one is a sub-issue of: shown under the header and sent with every create. */
  parent?: NewIssueParent;
  /** Creates a project in the team and resolves to its id; the Project chip then offers it. */
  onCreateProject?: (name: string) => Promise<string>;
  /** Creates a label in the team and resolves to its id; the Labels chip then offers it. */
  onCreateLabel?: (name: string) => Promise<string>;
  /**
   * The page's draft switch: when set, the dialog shows `Save to private draft` starting at this
   * value. Leave it out where there are no private drafts (the desktop today).
   */
  draftMode?: boolean;
  /**
   * A new logical id (UUIDv7); called twice per open and twice again after each create made with
   * Create more on (once for the operation, once for the issue); both stay the same across retries.
   */
  newId(): string;
  /**
   * Turns on images in the description (paste, drop and the attach button). Leave it out where
   * there are no uploads: the attach button is then hidden.
   */
  imageUploads?: NewIssueImageUploads;
  /**
   * What the first issue opens with, for a caller that already has one: a title, a description (a
   * ProseMirror `doc`) and a priority. Only the first issue of an open: Create more starts blank.
   */
  initialValues?: NewIssueInitialValues;
  /** What went wrong with the last submit, shown in the dialog; the app that has no toast sets it. */
  error?: string | null;
  /** Resolves when the issue (or the draft op) was saved; the dialog closes or resets then. */
  onSubmit(values: NewIssueValues, asDraft: boolean): Promise<void>;
  /**
   * The issue was saved and the dialog is closing because of it: the caller can show the issue.
   * Not called with Create more on, where the dialog stays open for the next one.
   */
  onCreated?(issueId: string, asDraft: boolean): void;
};

/** The device-wide memory of the Create more toggle. */
export const CREATE_MORE_KEY = "rumik.newIssue.createMore";

function readCreateMore(): boolean {
  try {
    return globalThis.localStorage?.getItem(CREATE_MORE_KEY) === "1";
  } catch {
    // Storage can throw (disabled cookies, a sandboxed frame): the toggle just starts off.
    return false;
  }
}

function writeCreateMore(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(CREATE_MORE_KEY, on ? "1" : "0");
  } catch {
    // Not remembered on this device; the toggle still works for this open.
  }
}

/** The dialog mounts only while open, so ids are generated once per open and a double click reuses them. */
export function NewIssueDialog(props: NewIssueDialogProps) {
  const copy = useUiCopy().issues.newIssue;
  // A title or description the person wrote. Escape, the X and a press outside then ask first.
  const typed = useRef(false);
  const [confirming, setConfirming] = useState(false);
  // The owner can close the dialog while the question is open: the next issue starts without it.
  useEffect(() => {
    if (!props.open) setConfirming(false);
  }, [props.open]);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open && typed.current) setConfirming(true);
        else props.onOpenChange(open);
      }}
    >
      {props.open ? <NewIssueContent {...props} typedRef={typed} /> : null}
      <DiscardConfirm
        open={props.open && confirming}
        title={copy.discardTitle}
        description={copy.discardBody}
        keepLabel={copy.keepEditing}
        discardLabel={copy.discard}
        onKeep={() => setConfirming(false)}
        onDiscard={() => {
          setConfirming(false);
          props.onOpenChange(false);
        }}
      />
    </Dialog>
  );
}

const PRIORITIES = [0, 4, 3, 2, 1] as const;

function NewIssueContent({
  onOpenChange,
  teamName,
  teamKey,
  statuses,
  initialStatusId,
  initialAssigneeMemberId,
  labels,
  members,
  projects,
  sprint,
  parent,
  onCreateProject,
  onCreateLabel,
  draftMode,
  imageUploads,
  error,
  newId,
  onSubmit,
  onCreated,
  initialValues,
  typedRef,
}: NewIssueDialogProps & { typedRef: RefObject<boolean> }) {
  const uiCopy = useUiCopy().issues;
  const copy = uiCopy.newIssue;
  const [ids, setIds] = useState(() => ({ operationId: newId(), issueId: newId() }));
  const firstIssueId = useRef(ids.issueId);
  const [title, setTitle] = useState(initialValues?.title ?? "");
  const [statusId, setStatusId] = useState(initialStatusId);
  const [priority, setPriority] = useState<Priority>(initialValues?.priority ?? 0);
  const [assignee, setAssignee] = useState(initialAssigneeMemberId ?? "");
  // The member id can arrive after the dialog opens: start assigned to that member unless the
  // person already picked someone else.
  const assigneeTouched = useRef(false);
  const initialAssignee = initialAssigneeMemberId ?? "";
  useEffect(() => {
    if (!assigneeTouched.current) setAssignee(initialAssignee);
  }, [initialAssignee]);
  const [projectId, setProjectId] = useState("");
  const [sprintId, setSprintId] = useState(sprint?.id ?? "");
  // The sprint rows can arrive after the composer opens: the chip then starts on the current
  // sprint, unless the person already picked something.
  const sprintTouched = useRef(false);
  const currentSprintId = sprint?.id ?? "";
  useEffect(() => {
    if (!sprintTouched.current) setSprintId(currentSprintId);
  }, [currentSprintId]);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [asDraft, setAsDraft] = useState(draftMode ?? false);
  const [createMore, setCreateMore] = useState(readCreateMore);
  const [expanded, setExpanded] = useState(false);
  const [description, setDescription] = useState<string | null>(() =>
    initialValues?.description === undefined ? null : JSON.stringify(initialValues.description),
  );
  // The description names an uploaded image, and an upload is still running.
  const [hasImage, setHasImage] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [imageNotice, setImageNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const descriptionRef = useRef<ComposerDescriptionHandle>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  // State lags a render: two submits in the same tick would both read `busy` as false.
  const submitting = useRef(false);

  // An issue that starts with a given title and description loses nothing while they are untouched.
  const prefill = ids.issueId === firstIssueId.current ? initialValues : undefined;
  const [startDescription] = useState(description);
  const typed =
    title.trim() !== (prefill?.title ?? "").trim() ||
    description !== (prefill === undefined ? null : startDescription);
  useLayoutEffect(() => {
    typedRef.current = typed;
    return () => {
      typedRef.current = false;
    };
  }, [typed, typedRef]);

  const draftTooLong =
    asDraft &&
    description !== null &&
    new TextEncoder().encode(description).length > MAX_DRAFT_DESCRIPTION_BYTES;

  const offline = imageUploads?.offline === true;
  // Images need a connection and a live create (a draft would outlive the upload's 24 hours).
  const imagesUnavailable = offline ? copy.imagesOffline : asDraft ? copy.imagesNotInDraft : null;
  const images: DescriptionImages | undefined =
    imageUploads === undefined
      ? undefined
      : {
          unavailable: imagesUnavailable,
          upload: (file, onProgress) => imageUploads.upload(file, ids.issueId, onProgress),
          urls: undefined,
          offline,
          notify: setImageNotice,
        };
  // A notice about a state that no longer holds (back online, the draft switch off) goes away.
  useEffect(() => {
    if (imagesUnavailable === null) setImageNotice(null);
  }, [imagesUnavailable]);

  const submit = async () => {
    if (title.trim() === "" || draftTooLong || submitting.current || uploading) return;
    if (hasImage && imagesUnavailable !== null) {
      setImageNotice(offline ? copy.reconnectForImages : copy.draftWithImages);
      return;
    }
    submitting.current = true;
    setBusy(true);
    let saved = false;
    try {
      await onSubmit(
        {
          ...ids,
          title: title.trim(),
          statusId,
          priority,
          assigneeMemberId: assignee === "" ? null : assignee,
          labelIds,
          projectId: projectId === "" ? null : projectId,
          sprintId: sprint === undefined || sprintId === "" ? null : sprintId,
          parentIssueId: parent?.id ?? null,
          descriptionJson: description,
        },
        asDraft,
      );
      saved = true;
    } catch {
      // The caller already showed the error; the dialog stays open for a retry with the same ids.
    } finally {
      submitting.current = false;
      setBusy(false);
    }
    if (!saved) return;
    if (!createMore) {
      onOpenChange(false);
      onCreated?.(ids.issueId, asDraft);
      return;
    }
    // A new issue needs new ids: reusing them would replay the create that just succeeded.
    setIds({ operationId: newId(), issueId: newId() });
    setTitle("");
    // A priority that came from the caller's prefill must not carry into the blank issue.
    if (initialValues?.priority !== undefined) setPriority(0);
    setDescription(null);
    setHasImage(false);
    setUploading(false);
    setImageNotice(null);
    titleRef.current?.focus();
  };

  // Cmd/Ctrl+Enter submits from any field, including a picker's search box. It is read in the
  // capture phase, before the editor's own keymaps (task item, list item, code block) or a node
  // view can take the event, and ends there so the editor never adds a line break for it.
  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    const native = event.nativeEvent;
    if (
      !native.isComposing &&
      matchesShortcut(
        "submit",
        {
          key: native.key,
          code: native.code,
          shiftKey: false,
          metaKey: native.metaKey,
          ctrlKey: native.ctrlKey,
          altKey: false,
        },
        {
          app: "web",
          os: currentOs(),
          anyMod: true,
        },
      )
    ) {
      event.preventDefault();
      event.stopPropagation();
      void submit();
    }
  };

  const statusOptions: ChipOption[] = statuses.map((status) => ({
    value: status.id,
    label: status.name,
    ...(status.category === undefined
      ? {}
      : {
          icon: (
            <StatusGlyph
              category={status.category}
              label={status.name}
              specReview={status.name === "Spec Review"}
            />
          ),
        }),
  }));
  const priorityOptions: ChipOption[] = PRIORITIES.map((value) => ({
    value: String(value),
    label: priorityName(value, uiCopy.priorities),
    icon: <PriorityIcon priority={value} />,
  }));
  const memberOptions: ChipOption[] = [
    { value: "", label: copy.noAssignee, icon: <Avatar name={null} /> },
    ...members
      .filter((member) => member.status === "active")
      .map((member) => ({
        value: member.memberId,
        label: member.displayName,
        icon: <Avatar name={member.displayName} />,
      })),
  ];
  const projectOptions: ChipOption[] = [
    { value: "", label: copy.noProject },
    ...(projects ?? []).map(projectOption),
  ];
  const sprintOptions: ChipOption[] =
    sprint === undefined
      ? []
      : [
          { value: "", label: copy.noSprint },
          { value: sprint.id, label: sprint.label },
        ];
  const labelOptions: ChipOption[] = labels.map((label) => ({
    value: label.id,
    label: label.name,
    ...(label.color === undefined
      ? {}
      : { icon: <span {...stylex.props(styles.dot)} style={{ backgroundColor: label.color }} /> }),
  }));

  return (
    <DialogContent
      showCloseButton={false}
      style={[styles.content, expanded && styles.expanded]}
      onKeyDownCapture={onKeyDownCapture}
    >
      <div {...stylex.props(styles.header)}>
        <DialogTitle style={styles.crumbs}>
          <span {...stylex.props(styles.teamKey)}>{teamKey ?? teamName}</span>
          <ChevronRight aria-hidden size={14} {...stylex.props(styles.crumbIcon)} />
          {copy.heading}
        </DialogTitle>
        <div {...stylex.props(styles.headerActions)}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={copy.expandAria}
            aria-pressed={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </Button>
          <DialogClose
            render={
              <Button type="button" variant="ghost" size="icon-sm" aria-label={copy.close}>
                <X size={15} />
              </Button>
            }
          />
        </div>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        {...stylex.props(styles.form)}
      >
        {parent === undefined ? null : (
          <div data-slot="new-issue-parent" {...stylex.props(styles.parent)}>
            <span>{copy.subIssueOf({ key: parent.key })}</span>
            <span {...stylex.props(styles.parentTitle)}>{parent.title}</span>
          </div>
        )}
        <div {...stylex.props(styles.fields)}>
          <input
            ref={titleRef}
            aria-label={copy.titleLabel}
            autoFocus
            placeholder={copy.titlePlaceholder}
            value={title}
            maxLength={500}
            onChange={(event) => setTitle(event.target.value)}
            {...stylex.props(styles.title)}
          />
          <div
            data-slot="new-issue-description"
            {...stylex.props(styles.descriptionSlot, expanded && styles.expandedSlot)}
          >
            {/* A new key per issue: Create more starts the next one with an empty editor. */}
            <ComposerDescriptionEditor
              key={ids.issueId}
              handleRef={descriptionRef}
              {...(initialValues?.description !== undefined && ids.issueId === firstIssueId.current
                ? { initialContent: initialValues.description }
                : {})}
              {...(images === undefined ? {} : { images })}
              onUploadingChange={setUploading}
              onChange={(content, withImage) => {
                setDescription(content === null ? null : JSON.stringify(content));
                setHasImage(withImage);
              }}
            />
          </div>
        </div>
        <div role="group" aria-label={copy.properties} {...stylex.props(styles.chips)}>
          <ChipPicker
            label={copy.status}
            options={statusOptions}
            value={statusId}
            onChange={setStatusId}
            searchPlaceholder={copy.statusSearch}
          />
          <ChipPicker
            label={copy.priority}
            options={priorityOptions}
            value={String(priority)}
            onChange={(value) => setPriority(Number(value) as Priority)}
            searchPlaceholder={copy.prioritySearch}
          />
          <ChipPicker
            label={copy.assignee}
            options={memberOptions}
            value={assignee}
            onChange={(value) => {
              assigneeTouched.current = true;
              setAssignee(value);
            }}
            searchPlaceholder={copy.assigneeSearch}
          />
          {(projects !== undefined && projects.length > 0) || onCreateProject !== undefined ? (
            <ChipPicker
              label={copy.project}
              options={projectOptions}
              value={projectId}
              onChange={setProjectId}
              searchPlaceholder={copy.projectSearch}
              onCreate={onCreateProject}
              createLabel={(name) => copy.createProject({ name })}
            />
          ) : null}
          {sprint === undefined ? null : (
            <ChipPicker
              label={copy.sprint}
              options={sprintOptions}
              value={sprintId}
              onChange={(next) => {
                sprintTouched.current = true;
                setSprintId(next);
              }}
              searchPlaceholder={copy.sprintSearch}
            />
          )}
          {labels.length > 0 || onCreateLabel !== undefined ? (
            <ChipPicker
              multiple
              label={copy.labels}
              emptyText={copy.labels}
              options={labelOptions}
              value={labelIds}
              onChange={setLabelIds}
              searchPlaceholder={copy.labelsSearch}
              onCreate={onCreateLabel}
              createLabel={(name) => copy.createLabel({ name })}
            />
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label={copy.moreOptions}
                  {...stylex.props(styles.overflow)}
                />
              }
            >
              <Ellipsis size={14} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => setExpanded((value) => !value)}>
                {expanded ? copy.collapse : copy.expand}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setStatusId(initialStatusId);
                  setPriority(0);
                  assigneeTouched.current = false;
                  setAssignee(initialAssignee);
                  setProjectId("");
                  setLabelIds([]);
                }}
              >
                {copy.reset}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {imageNotice !== null ? (
          <p role="status" {...stylex.props(styles.error)}>
            {imageNotice}
          </p>
        ) : null}
        {draftTooLong ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {copy.descriptionTooLong}
          </p>
        ) : error ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        ) : null}
        <div {...stylex.props(styles.footer)}>
          <div {...stylex.props(styles.footerStart)}>
            {imageUploads === undefined ? null : (
              <AttachFileButton
                refusal={imagesUnavailable}
                onRefused={setImageNotice}
                onFiles={(files) => descriptionRef.current?.attach(files)}
              />
            )}
            {draftMode === undefined ? null : (
              <label htmlFor="new-issue-as-draft" {...stylex.props(styles.toggle)}>
                <Switch
                  id="new-issue-as-draft"
                  aria-label={copy.saveToDraft}
                  nativeButton
                  render={<button type="button" />}
                  checked={asDraft}
                  disabled={hasImage || uploading}
                  title={hasImage ? copy.draftWithImages : undefined}
                  onCheckedChange={(checked) => setAsDraft(checked)}
                  style={styles.switch}
                />
                {copy.saveToDraft}
              </label>
            )}
          </div>
          <label htmlFor="new-issue-create-more" {...stylex.props(styles.toggle)}>
            <Switch
              id="new-issue-create-more"
              aria-label={copy.createMore}
              nativeButton
              render={<button type="button" />}
              checked={createMore}
              onCheckedChange={(checked) => {
                setCreateMore(checked);
                writeCreateMore(checked);
              }}
              style={styles.switch}
            />
            {copy.createMore}
          </label>
          <Button type="submit" disabled={busy || uploading || title.trim() === "" || draftTooLong}>
            {asDraft ? copy.addToDraft : copy.create}
            <span aria-hidden {...stylex.props(styles.submitKeys)}>
              <Keys keys={shortcutKeys("submit", "web", currentOs()) ?? []} />
            </span>
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
