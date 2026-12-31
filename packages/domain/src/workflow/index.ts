import type { RuleTrigger, StatusCategory } from "../git";

export type WorkflowStatusDocument = {
  name: string;
  category: StatusCategory;
  renameFrom?: string;
};

export type WorkflowRuleDocument = {
  on: RuleTrigger;
  moveTo: string | null;
  repo?: string;
  branch?: string;
  allowBackward?: boolean;
  enabled?: boolean;
};

export type WorkflowDocument = {
  statuses?: WorkflowStatusDocument[];
  rules?: WorkflowRuleDocument[];
};

export const AGENTIC_WORKFLOW: WorkflowDocument = {
  statuses: [
    { name: "Backlog", category: "backlog" },
    { name: "Todo", category: "unstarted" },
    { name: "Spec Review", category: "unstarted" },
    { name: "Ready for Agent work", category: "unstarted" },
    { name: "In Progress", category: "started" },
    { name: "Code Review", category: "review", renameFrom: "In Review" },
    { name: "Changes Requested", category: "review" },
    { name: "Manual QA", category: "review" },
    { name: "Done", category: "completed" },
    { name: "Canceled", category: "canceled" },
  ],
  rules: [
    {
      on: "open_without_changes_requested",
      moveTo: "Code Review",
      allowBackward: true,
    },
    {
      on: "any_changes_requested",
      moveTo: "Changes Requested",
      allowBackward: true,
    },
    {
      on: "all_closing_merged",
      moveTo: "Manual QA",
    },
  ],
};
