/**
 * The English words of the shared components, grouped by area. Components read them through
 * `useUiCopy`, and the `ui` block of the message catalogs has the same shape.
 */
import { COMMON_COPY } from "./common";
import { DIRECTORY_COPY } from "./directory";
import { DOCS_COPY } from "./docs";
import { EDITOR_COPY } from "./editor";
import { GETTING_STARTED_COPY } from "./getting-started";
import { HOME_COPY } from "./home";
import { FEEDBACK_COPY } from "./feedback";
import { ISSUES_COPY } from "./issues";
import { NAV_COPY_BY_AREA } from "./nav";
import { TWO_STEP_COPY } from "./two-step";

export { toUiMessages } from "./messages";

export const UI_COPY = {
  common: COMMON_COPY,
  nav: NAV_COPY_BY_AREA,
  issues: ISSUES_COPY,
  feedback: FEEDBACK_COPY,
  editor: EDITOR_COPY,
  docs: DOCS_COPY,
  home: HOME_COPY,
  gettingStarted: GETTING_STARTED_COPY,
  directory: DIRECTORY_COPY,
  twoStep: TWO_STEP_COPY,
};
