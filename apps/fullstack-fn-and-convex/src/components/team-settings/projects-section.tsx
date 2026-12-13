import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useState } from "react";
import { Button, Field, FieldLabel, Input } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";

import { Actions, FormRow, Grow, List, Muted, Row, Section } from "@/components/page";
import { NameEditor, useRun } from "./catalog-parts";

type SectionProps = { workspaceId: string; teamId: string; canManage: boolean; canRead: boolean };

export function ProjectsSection({ workspaceId, teamId, canManage, canRead }: SectionProps) {
  const projects = useQuery(
    convexQuery(api.projects.listProjects, canRead ? { workspaceId } : "skip"),
  );
  const createProject = useMutation(api.projects.createProject);
  const run = useRun();
  const scope = scopeKey.team(teamId);
  const [name, setName] = useState("");

  const rows = (projects.data ?? []).filter((row) => row.scopeKey === scope);

  return (
    <Section title="Projects">
      {!canRead ? (
        <Muted>Join this team to see its projects.</Muted>
      ) : (
        <>
          {rows.length === 0 ? (
            <Muted>No team projects yet.</Muted>
          ) : (
            <List>
              {rows.map((row) => (
                <ProjectItem
                  key={row.id}
                  row={row}
                  workspaceId={workspaceId}
                  canManage={canManage}
                />
              ))}
            </List>
          )}
          {canManage ? (
            <FormRow
              onSubmit={() => {
                if (name.trim() === "") return;
                void run(async () => {
                  await createProject({
                    operationId: newLogicalId(),
                    workspaceId,
                    scopeKey: scope,
                    name,
                  });
                  setName("");
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor="new-project-name">New project name</FieldLabel>
                <Input
                  id="new-project-name"
                  aria-label="New project name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Button type="submit" size="sm" disabled={name.trim() === ""}>
                Add project
              </Button>
            </FormRow>
          ) : null}
        </>
      )}
    </Section>
  );
}

function ProjectItem(props: {
  row: { id: string; name: string };
  workspaceId: string;
  canManage: boolean;
}) {
  const { row, workspaceId, canManage } = props;
  const updateProject = useMutation(api.projects.updateProject);
  const run = useRun();
  const [name, setName] = useState(row.name);

  if (!canManage) {
    return (
      <Row>
        <Grow>{row.name}</Grow>
      </Row>
    );
  }
  return (
    <Row>
      <Grow>
        <Actions>
          <NameEditor
            kind="project"
            name={row.name}
            draft={name}
            dirty={name.trim() !== row.name}
            onChange={setName}
            onSave={() =>
              void run(() =>
                updateProject({
                  operationId: newLogicalId(),
                  workspaceId,
                  projectId: row.id,
                  name,
                }),
              )
            }
          />
        </Actions>
      </Grow>
    </Row>
  );
}
