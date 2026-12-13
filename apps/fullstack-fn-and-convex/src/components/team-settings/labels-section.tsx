import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import * as stylex from "@stylexjs/stylex";
import { useMutation } from "convex/react";
import { useState } from "react";
import { Button, Field, FieldLabel, Input } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";

import { Actions, FormRow, Grow, List, Muted, Row, Section } from "@/components/page";
import { NameEditor, useRun } from "./catalog-parts";

const styles = stylex.create({
  dot: {
    borderRadius: "999px",
    display: "inline-block",
    flexShrink: 0,
    height: "10px",
    width: "10px",
  },
  picker: { blockSize: "28px", cursor: "pointer", inlineSize: "36px", padding: 0 },
});

/** The backend accepts `#rrggbb` only (`validateColor`), which `<input type="color">` always yields. */
const DEFAULT_COLOR = "#6b7280";

type SectionProps = { workspaceId: string; teamId: string; canManage: boolean; canRead: boolean };
type LabelRow = { id: string; name: string; color: string };

export function LabelsSection({ workspaceId, teamId, canManage, canRead }: SectionProps) {
  const labels = useQuery(convexQuery(api.labels.listLabels, canRead ? { workspaceId } : "skip"));
  const createLabel = useMutation(api.labels.createLabel);
  const run = useRun();
  const scope = scopeKey.team(teamId);
  const [name, setName] = useState("");
  const [color, setColor] = useState(DEFAULT_COLOR);

  const rows = (labels.data ?? []).filter((row) => row.scopeKey === scope);

  return (
    <Section title="Labels">
      {!canRead ? (
        <Muted>Join this team to see its labels.</Muted>
      ) : (
        <>
          {rows.length === 0 ? (
            <Muted>No team labels yet.</Muted>
          ) : (
            <List>
              {rows.map((row) => (
                <LabelItem key={row.id} row={row} workspaceId={workspaceId} canManage={canManage} />
              ))}
            </List>
          )}
          {canManage ? (
            <FormRow
              onSubmit={() => {
                if (name.trim() === "") return;
                void run(async () => {
                  await createLabel({
                    operationId: newLogicalId(),
                    workspaceId,
                    scopeKey: scope,
                    name,
                    color,
                  });
                  setName("");
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor="new-label-name">New label name</FieldLabel>
                <Input
                  id="new-label-name"
                  aria-label="New label name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <input
                type="color"
                aria-label="New label color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
                {...stylex.props(styles.picker)}
              />
              <Button type="submit" size="sm" disabled={name.trim() === ""}>
                Add label
              </Button>
            </FormRow>
          ) : null}
        </>
      )}
    </Section>
  );
}

function LabelItem(props: { row: LabelRow; workspaceId: string; canManage: boolean }) {
  const { row, workspaceId, canManage } = props;
  const updateLabel = useMutation(api.labels.updateLabel);
  const run = useRun();
  const [name, setName] = useState(row.name);
  const [color, setColor] = useState(row.color);
  const dirty = name.trim() !== row.name || color !== row.color;

  if (!canManage) {
    return (
      <Row>
        <span {...stylex.props(styles.dot)} style={{ backgroundColor: row.color }} />
        <Grow>{row.name}</Grow>
      </Row>
    );
  }
  return (
    <Row>
      <span {...stylex.props(styles.dot)} style={{ backgroundColor: color }} />
      <Grow>
        <Actions>
          <NameEditor
            kind="label"
            name={row.name}
            draft={name}
            dirty={dirty}
            onChange={setName}
            onSave={() =>
              void run(() =>
                updateLabel({
                  operationId: newLogicalId(),
                  workspaceId,
                  labelId: row.id,
                  ...(name !== row.name ? { name } : {}),
                  ...(color !== row.color ? { color } : {}),
                }),
              )
            }
          />
          <input
            type="color"
            aria-label={`Color of label ${row.name}`}
            value={color}
            onChange={(event) => setColor(event.target.value)}
            {...stylex.props(styles.picker)}
          />
        </Actions>
      </Grow>
    </Row>
  );
}
