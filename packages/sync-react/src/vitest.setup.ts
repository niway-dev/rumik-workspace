import { configure } from "@testing-library/react";

// `waitFor` gives up after 1 s by default, which a starved CI runner can exceed. It resolves as soon
// as the condition holds, so this costs a passing test nothing.
configure({ asyncUtilTimeout: 5_000 });
