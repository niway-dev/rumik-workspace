import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useState } from "react";
import { Button, Field, FieldLabel, Input, StatusGlyph, type StatusCategory } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";

import { Actions, FormRow, Grow, List, Muted, NativeSelect, Row, Section } from "@/components/page";
import { NameEditor, useRun } from "./catalog-parts";

/** The categories of `statusCategoryValidator`, in workflow order. */
const CATEGORIES: { value: StatusCategory; label: string }[] = [
  { value: "backlog", label: "Backlog" },
  { value: "unstarted", label: "Unstarted" },
  { value: "started", label: "Started" },
  { value: "review", label: "Review" },
  { value: "completed", label: "Completed" },
  { value: "canceled", label: "Canceled" },
];

const categoryLabel = (category: string) =>
  CATEGORIES.find((entry) => entry.value === category)?.label ?? category;

type SectionProps = { workspaceId: string; teamId: string; canManage: boolean; canRead: boolean };
type StatusRow = { id: string; name: string; category: StatusCategory; position: number };

export function StatusesSection({ workspaceId, teamId, canManage, canRead }: SectionProps) {
  const statuses = useQuery(
    convexQuery(api.statuses.listStatuses, canRead ? { teamId, workspaceId } : "skip"),
  );
  const createStatus = useMutation(api.statuses.createStatus);
  const updateStatus = useMutation(api.statuses.updateStatus);
  const run = useRun();
  const [name, setName] = useState("");
  const [category, setCategory] = useState<StatusCategory>("unstarted");

  const rows = [...((statuses.data ?? []) as StatusRow[])].sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  );

  /**
   * Moves one status past its neighbour with a single `updateStatus`: its new `position` sits
   * between the neighbour and the status beyond it, so no two statuses ever share a position and
   * a failed call changes nothing.
   */
  const move = (index: number, delta: -1 | 1) => {
    const moving = rows[index];
    const neighbour = rows[index + delta];
    if (moving === undefined || neighbour === undefined) return;
    const beyond = rows[index + 2 * delta];
    const position =
      beyond === undefined
        ? neighbour.position + delta
        : (neighbour.position + beyond.position) / 2;
    void run(() =>
      updateStatus({
        operationId: newLogicalId(),
        workspaceId,
        statusId: moving.id,
        position,
      }),
    );
  };

  return (
    <Section title="Statuses">
      {!canRead ? (
        <Muted>Join this team to see its statuses.</Muted>
      ) : (
        <>
          <List>
            {rows.map((row, index) => (
              <StatusItem
                key={row.id}
                row={row}
                workspaceId={workspaceId}
                canManage={canManage}
                isFirst={index === 0}
                isLast={index === rows.length - 1}
                onMove={(delta) => move(index, delta)}
              />
            ))}
          </List>
          {canManage ? (
            <FormRow
              onSubmit={() => {
                if (name.trim() === "") return;
                void run(async () => {
                  await createStatus({
                    operationId: newLogicalId(),
                    workspaceId,
                    teamId,
                    name,
                    category,
                  });
                  setName("");
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor="new-status-name">New status name</FieldLabel>
                <Input
                  id="new-status-name"
                  aria-label="New status name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <NativeSelect
                aria-label="New status category"
                value={category}
                onChange={(event) => setCategory(event.target.value as StatusCategory)}
              >
                {CATEGORIES.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </NativeSelect>
              <Button type="submit" size="sm" disabled={name.trim() === ""}>
                Add status
              </Button>
            </FormRow>
          ) : null}
        </>
      )}
    </Section>
  );
}

function StatusItem(props: {
  row: StatusRow;
  workspaceId: string;
  canManage: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (delta: -1 | 1) => void;
}) {
  const { row, workspaceId, canManage, isFirst, isLast, onMove } = props;
  const updateStatus = useMutation(api.statuses.updateStatus);
  const run = useRun();
  const [name, setName] = useState(row.name);

  return (
    <Row>
      <StatusGlyph category={row.category} label={categoryLabel(row.category)} />
      {canManage ? (
        <>
          <Grow>
            <Actions>
              <NameEditor
                kind="status"
                name={row.name}
                draft={name}
                dirty={name.trim() !== row.name}
                onChange={setName}
                onSave={() =>
                  void run(() =>
                    updateStatus({
                      operationId: newLogicalId(),
                      workspaceId,
                      statusId: row.id,
                      name,
                    }),
                  )
                }
              />
            </Actions>
          </Grow>
          <Muted>{categoryLabel(row.category)}</Muted>
          <Actions>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Move ${row.name} up`}
              disabled={isFirst}
              onClick={() => onMove(-1)}
            >
              Move up
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Move ${row.name} down`}
              disabled={isLast}
              onClick={() => onMove(1)}
            >
              Move down
            </Button>
          </Actions>
        </>
      ) : (
        <>
          <Grow>{row.name}</Grow>
          <Muted>{categoryLabel(row.category)}</Muted>
        </>
      )}
    </Row>
  );
}
