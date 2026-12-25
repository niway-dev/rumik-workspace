import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";

import { THEME_COOKIE, parseThemePreference, type ThemePreference } from "./preference";
import { readThemePreference } from "./store";

/** The choice of this request on the server, of this browser on the client. */
export const getThemePreference = createIsomorphicFn()
  .server((): ThemePreference => parseThemePreference(getCookie(THEME_COOKIE)))
  .client((): ThemePreference => readThemePreference());
